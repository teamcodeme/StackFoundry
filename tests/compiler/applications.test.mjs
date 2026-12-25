// JDL application / deployment blocks and service assignment (Phase 5, ADR 0027).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { validateIR } from '../../packages/core/compiler/dist/index.js';
import { c, codes, entity, ok } from '../helpers/compiler.mjs';

const SHOP = `
application {
  config { baseName gateway, applicationType gateway, packageName com.shop.gateway, serverPort 8080, languages [en, fr] }
  entities *
}
application {
  config { baseName store, applicationType microservice, serverPort 8081, authenticationType jwt }
  entities Product, Category
  dto * with mapstruct
}
application {
  config {
    baseName invoice
    applicationType microservice
    serverPort 8082
  }
  entities Invoice
}
deployment { deploymentType kubernetes, appsFolders [gateway, store, invoice], kubernetesNamespace shop }
deployment { deploymentType docker-compose appsFolders [gateway, store] }
entity Product { name String required }
entity Category { name String }
entity Invoice { code String }
entity Banner { text String }
relationship ManyToOne { Product{category} to Category }
`;

test('applications: blocks become IR applications, deployments and entity owners', () => {
  const ir = ok('shop.jdl', SHOP);
  assert.equal(validateIR(ir).ok, true);
  assert.deepEqual(ir.applications.map(a => [a.name, a.type, a.port, a.entities]), [
    ['gateway', 'gateway', 8080, ['Banner', 'Category', 'Invoice', 'Product']],
    ['invoice', 'microservice', 8082, ['Invoice']],
    ['store', 'microservice', 8081, ['Category', 'Product']],
  ]);
  const gw = ir.applications[0];
  assert.equal(gw.config.packageName, 'com.shop.gateway');
  assert.deepEqual(gw.config.languages, ['en', 'fr']);
  assert.deepEqual(ir.deployments.map(d => [d.type, d.applications, d.config.kubernetesNamespace]), [
    ['kubernetes', ['gateway', 'store', 'invoice'], 'shop'],
    ['docker-compose', ['gateway', 'store'], undefined],
  ]);
  // Microservices own what they list; the gateway owns what no microservice lists.
  assert.deepEqual(['Product', 'Category', 'Invoice', 'Banner'].map(n => entity(ir, n).service), ['store', 'store', 'invoice', 'gateway']);
  // Options inside a block apply to that block's entities only.
  assert.equal(entity(ir, 'Product').features.dto, 'mapstruct');
  assert.equal(entity(ir, 'Invoice').features.dto, undefined);
});

test('applications: a schema without blocks keeps the IR as before', () => {
  const ir = ok('a.jdl', 'entity A { name String }');
  assert.equal('applications' in ir, false);
  assert.equal('deployments' in ir, false);
  assert.equal('service' in entity(ir, 'A'), false);
});

test('applications: the microservice option assigns owners and must agree with the blocks', () => {
  const ir = ok('m.jdl', 'entity A\nentity B\nmicroservice A, B with store');
  assert.deepEqual([entity(ir, 'A').service, entity(ir, 'B').service], ['store', 'store']);
  assert.deepEqual(codes('m.jdl', 'entity A\nmicroservice A with store\nmicroservice A with billing'), ['NK3012']);
  const blocks = `application { config { baseName store, applicationType microservice } entities A }
application { config { baseName billing, applicationType microservice } entities B }
entity A
entity B
`;
  assert.deepEqual(codes('m.jdl', `${blocks}microservice A with billing`), ['NK3012']);
  assert.deepEqual(codes('m.jdl', `${blocks}microservice B with shipping`), ['NK3012']);
  assert.deepEqual(codes('m.jdl', 'application { config { baseName store, applicationType microservice } entities A }\nentity A\nentity B\nmicroservice B with shipping'), ['NK3017']);
});

test('applications: every entity needs an owner, and two microservices cannot own one entity', () => {
  assert.deepEqual(codes('m.jdl', 'application { config { baseName store, applicationType microservice } entities A }\nentity A\nentity B'), ['NK3018']);
  assert.deepEqual(codes('m.jdl', `application { config { baseName store, applicationType microservice } entities A }
application { config { baseName billing, applicationType microservice } entities A }
entity A`), ['NK3012']);
});

test('applications: config errors are reported with their location', () => {
  const cases = [
    ['application { config { applicationType microservice } entities * }\nentity A', 'NK3018'],
    ['application { config { baseName "my-app" } entities * }\nentity A', 'NK3018'],
    ['application { config { baseName a } }\napplication { config { baseName A } }\nentity X', 'NK3018'],
    ['application { config { baseName a, applicationType sidecar } }\nentity X', 'NK3018'],
    ['application { config { baseName a, serverPort 70000 } }\nentity X', 'NK3018'],
    ['application { config { baseName a, baseName b } }\nentity X', 'NK3018'],
    ['application { config { baseName a } entities Nope }\nentity X', 'NK3009'],
    ['application { config { baseName a } }\napplication { config { baseName g, applicationType gateway } entities X }\nentity X', 'NK3018'],
    ['application { config { baseName a } }\ndeployment { deploymentType kubernetes appsFolders [a, b] }\nentity X', 'NK3017'],
    ['application { config { baseName a } }\ndeployment { appsFolders [a] }\nentity X', 'NK3018'],
    ['application { config { baseName a } }\ndeployment { deploymentType kubernetes }\nentity X', 'NK3018'],
  ];
  for (const [src, code] of cases) {
    const r = c('x.jdl', src);
    assert.equal(r.ok, false, src);
    assert.ok(r.diagnostics.some(d => d.code === code && d.span), `${src}: ${JSON.stringify(r.diagnostics.map(d => d.code))}`);
  }
});

test('applications: only one-way references may cross services (ADR 0035)', () => {
  const base = 'entity A\nentity B\nmicroservice A with store\nmicroservice B with billing\n';
  for (const rel of ['relationship ManyToOne { A{b} to B }', 'relationship OneToOne { A{b} to B }']) {
    const r = c('m.jdl', base + rel);
    assert.deepEqual(r.diagnostics.filter(d => d.severity === 'error').map(d => d.code), [], rel);
  }
  const refused = [
    ['relationship ManyToOne { A{b} to B{as} }', /inverse field B\.as/],
    ['relationship ManyToMany { A{bs} to B }', /ManyToMany/],
    ['relationship ManyToOne { A{b(name)} to B }', /display fields/],
    ['relationship OneToMany { B{as} to A{b} }', /inverse field B\.as/],
    ['relationship OneToMany { B to A{b} }', /inverse field B\.a /],
  ];
  for (const [rel, why] of refused) {
    const r = c('m.jdl', base.replace('entity B', 'entity B { name String }') + rel);
    assert.deepEqual(r.diagnostics.map(d => d.code), ['NK3019'], rel);
    assert.match(r.diagnostics[0].message, /store -> billing|billing -> store/);
    assert.match(r.diagnostics[0].message, why);
  }
});

test('applications: a monolith block is accepted and owns nothing', () => {
  const ir = ok('m.jdl', 'application { config { baseName shop, applicationType monolith, packageName com.shop } entities * }\nentity A');
  assert.deepEqual(ir.applications.map(a => [a.name, a.type, a.entities]), [['shop', 'monolith', ['A']]]);
  assert.equal(entity(ir, 'A').service, undefined);
});

test('applications: JDL round-trips applications, deployments and owners; GDL reports the loss', async () => {
  const { emitSchema } = await import('../../packages/core/compiler/dist/index.js');
  const strip = ir => JSON.parse(JSON.stringify(ir, (k, v) => (k === 'span' || k === 'sources' ? undefined : v)));
  const ir = ok('shop.jdl', SHOP);
  const out = emitSchema(ir, 'jdl');
  assert.equal(out.ok, true, JSON.stringify(out.diagnostics));
  assert.deepEqual(strip(ok('again.jdl', out.text)), strip(ir));
  const lossy = emitSchema(ir, 'gdl');
  assert.equal(lossy.ok, false);
  assert.ok(lossy.diagnostics.some(d => d.code === 'NK6001' && /application block 'store'/.test(d.message)));
  const opt = ok('m.jdl', 'entity A\nentity B\nmicroservice A, B with store');
  const back = emitSchema(opt, 'jdl');
  assert.match(back.text, /^microservice A, B with store$/m);
  assert.deepEqual(strip(ok('m2.jdl', back.text)), strip(opt));
});

test('applications: gateways, microservices (ADR 0028) and kubernetes deployments (ADR 0029) are supported', async () => {
  const { checkCapabilities, parseConfig } = await import('../../packages/core/compiler/dist/index.js');
  const config = parseConfig('configVersion: 1\nproject: { name: shop }\n', 'c.yaml').config;
  const r = checkCapabilities(ok('shop.jdl', SHOP), config);
  for (const cap of ['topology.gateway', 'topology.microservice']) assert.equal(r.findings.find(f => f.capability === cap)?.status, 'supported', cap);
  assert.equal(r.findings.find(f => f.capability === 'deployment.kubernetes')?.status, 'supported');
  assert.equal(r.generationReady, true);
  const mono = checkCapabilities(ok('m.jdl', 'application { config { baseName shop } entities * }\nentity A { name String }'), config);
  assert.equal(mono.generationReady, true);
});
