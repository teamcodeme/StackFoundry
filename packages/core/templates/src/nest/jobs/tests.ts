import type { ProjectModel } from '../model.js';
import { GENERATED_TS, file } from '../shared/code.js';
import { JOBS_TRIGGER_PATH, jobsRoute } from './model.js';

/** tests/generated/contract/jobs.test.ts */
export function jobsTest(m: ProjectModel): string {
  const { mode } = m.tenancy;
  const multi = mode !== 'single';
  const r = jobsRoute(m);
  const none = multi ? ', tenant: null' : '';
  const entity = m.entities.find(e => e.scope === 'tenant' && e.actions.includes('read'));
  return file(`${GENERATED_TS}
// Scheduled jobs (ADR 0071): each time runs once over all replicas, runs never overlap, a failed or abandoned run is tried
// again, and only ${r.role} or the holder of the trigger token starts anything.
import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { after, afterEach, before, describe, it } from 'node:test';
import { ModuleRef } from '@nestjs/core';
import { DataSource } from 'typeorm';
import type { JobContext, JobDefinition } from '../../../apps/api/src/jobs/job.types.generated.js';
import { JobRunner, type JobRunView, type JobView } from '../../../apps/api/src/jobs/job-runner.generated.js';
import { UnitOfWork } from '../../../apps/api/src/database/unit-of-work.generated.js';${multi && entity ? `
import { ${entity.name}Service } from '../../../apps/api/src/modules/${m.domain}/entities/${entity.kebab}/services/${entity.kebab}.service.js';` : ''}
import { startTestApp, type TestApp } from '../support/test-app.js';

const PATH = '${r.path}';
const TRIGGER = '${JOBS_TRIGGER_PATH}';

describe('scheduled jobs', () => {
  const triggerToken = randomBytes(24).toString('base64url');
  let t: TestApp;
  let runner: JobRunner;
  /** A second replica on the same database. */
  let other: JobRunner;
  let token: string;

  const name = (): string => 'test-' + randomUUID();
  const define = (job: Partial<JobDefinition> & Pick<JobDefinition, 'run'>): JobDefinition => ({ name: name(), schedule: '0 0 1 1 *', ...job });
  const use = (...jobs: JobDefinition[]): void => { runner.useJobs(jobs); other.useJobs(jobs); };
  const finish = async (r: JobRunner): Promise<string[]> => Promise.all(await r.pass());
  /** Lets the time of a job come. */
  const due = async (job: JobDefinition, ago = '1 second'): Promise<void> => {
    await runner.list();
    await t.dataSource.query('UPDATE scheduled_job SET next_run_at = now() - $2::interval WHERE name = $1', [job.name, ago]);
  };
  const runs = (job: JobDefinition): Promise<JobRunView[]> => runner.runs(job.name, 100);

  before(async () => {
    t = await startTestApp({ JOBS_SCHEDULER: 'false', JOBS_TRIGGER_TOKEN: triggerToken, JOBS_RETRY_MS: '100', JOBS_LEASE_MS: '1000', JOBS_CONCURRENCY: '50' });
    runner = t.app.get(JobRunner);
    other = new JobRunner(t.app.get(DataSource), t.app.get(UnitOfWork, { strict: false }), t.app.get(ModuleRef));
    token = await t.${multi ? 'platformAdmin' : 'admin'}();
  });
  afterEach(() => { use(); });
  after(async () => { await t?.close(); });

  it('runs a time once, whichever replica sees it first, and plans the next one', async () => {
    const seen: JobContext[] = [];
    const job = define({ async run(ctx) { seen.push(ctx); } });
    use(job);
    assert.deepEqual(await finish(runner), [], 'a new job does not run for the past');
    await due(job, '3 days');
    const outcomes = await Promise.all([runner, other, runner, other].map(finish));
    assert.deepEqual(outcomes.flat(), ['succeeded']);
    assert.equal(seen.length, 1);
    assert.ok(Math.abs(seen[0]!.dueAt.getTime() - (Date.now() - 3 * 86_400_000)) < 60_000, 'one run for all that was missed, with the first time');
    const [run] = await runs(job);
    assert.deepEqual([run?.status, run?.trigger, run?.attempts, run?.error, run?.id], ['succeeded', 'schedule', 1, null, seen[0]!.runId]);
    const listed = (await runner.list())[0]!;
    assert.ok(Date.parse(listed.nextRunAt!) > Date.now());
    assert.equal(listed.lastRun?.id, run!.id);
  });

  it('never runs a job twice at the same time, and lets one run wait', async () => {
    let release = (): void => undefined;
    const gate = new Promise<void>(resolve => { release = resolve; });
    let running = 0;
    let most = 0;
    const job = define({ async run() { most = Math.max(most, running += 1); await gate; running -= 1; } });
    use(job);
    await runner.request(job.name, 'test');
    const first = await runner.pass();
    assert.equal(first.length, 1);
    for (let i = 0; i < 3; i++) await due(job).then(() => other.pass());
    await runner.request(job.name, 'test');
    assert.deepEqual((await runs(job)).map(r => r.status).sort(), ['queued', 'running']);
    release();
    await Promise.all(first);
    assert.deepEqual(await finish(other), ['succeeded']);
    assert.equal(most, 1);
  });

  it('tries a failing run again, later each time, and gives up after the last attempt', async () => {
    const attempts: string[] = [];
    const job = define({ attempts: 2, async run(ctx) { attempts.push(ctx.runId + ctx.attempt); throw new Error('the printer is on fire'); } });
    use(job);
    const [id] = await runner.request(job.name, 'test');
    assert.deepEqual(await finish(runner), ['retry']);
    assert.deepEqual(await finish(runner), [], 'not before its time');
    await new Promise(resolve => setTimeout(resolve, 150));
    assert.deepEqual(await finish(other), ['failed']);
    assert.deepEqual(attempts, [id + '1', id + '2']);
    const [run] = await runs(job);
    assert.deepEqual([run?.status, run?.error], ['failed', 'the printer is on fire']);
    assert.deepEqual(await finish(runner), []);
  });

  it('gives a run to another replica when its process died, and stops the first one if it comes back', async () => {
    let calls = 0;
    const job = define({ async run(ctx) {
      if ((calls += 1) > 1) return;
      await new Promise((_, reject) => { ctx.signal.addEventListener('abort', () => { reject(ctx.signal.reason as Error); }); });
    } });
    use(job);
    const [id] = await runner.request(job.name, 'test');
    const [first] = await runner.pass();
    assert.deepEqual(await finish(other), [], 'the lease holds');
    await t.dataSource.query("UPDATE job_run SET locked_until = now() - interval '1 second' WHERE id = $1", [id]);
    assert.deepEqual(await finish(other), ['succeeded']);
    assert.equal(await first, 'retry', 'it noticed that the run is no longer its own');
    const [run] = await runs(job);
    assert.deepEqual([run?.status, run?.attempts, calls], ['succeeded', 2, 2], 'the first process did not overwrite the result');
  });

  it('aborts a job that takes too long', async () => {
    const job = define({ attempts: 1, timeoutMs: 1000, async run(ctx) { await new Promise<void>(resolve => { ctx.signal.addEventListener('abort', () => { resolve(); }); }); } });
    use(job);
    await runner.request(job.name, 'test');
    assert.deepEqual(await finish(runner), ['failed'], 'returning early is not success');
    assert.match((await runs(job))[0]?.error ?? '', /longer than 1000 ms/);
  });

  it('hands a run over without losing an attempt when the process stops', async () => {
    const job = define({ attempts: 1, async run(ctx) { await new Promise((_, reject) => { ctx.signal.addEventListener('abort', () => { reject(new Error('aborted')); }); }); } });
    use(job);
    await runner.request(job.name, 'test');
    const stopping = new JobRunner(t.app.get(DataSource), t.app.get(UnitOfWork, { strict: false }), t.app.get(ModuleRef));
    stopping.useJobs([job]);
    const [attempt] = await stopping.pass();
    await stopping.beforeApplicationShutdown();
    assert.equal(await attempt, 'stopped');
    const [run] = await runs(job);
    assert.deepEqual([run?.status, run?.attempts], ['queued', 0]);
  });
${multi ? `
  it('runs for every active tenant on its own, inside the data of that tenant', async () => {
    const [one, two, suspended] = [await t.createTenant(), await t.createTenant(), await t.createTenant('suspended')];${mode === 'hybrid' ? '\n    await t.dedicateTenant(two);' : ''}
    const seen = new Map<string, number>();
    const job = define({ forEachTenant: true, roles: [${multi && entity ? (entity.policy.roles['read'] ?? []).slice(0, 1).map(x => `'${x}'`).join(', ') : ''}], attempts: 1, async run(ctx) {
      if (ctx.tenantId === one) throw new Error('only this tenant fails');
      const { total } = ${entity ? `await ctx.get(${entity.name}Service).findAll({ page: 0, size: 1, sort: [], where: [] })` : '{ total: 0 }'};
      seen.set(ctx.tenantId!, total);
    } });
    use(job);
    for (const tenant of [one, two]) assert.equal((await runner.request(job.name, 'test', tenant)).length, 1);
    assert.deepEqual(await runner.request(job.name, 'test', suspended), []);
    // Suspended after it was planned: skipped, not failed.
    const late = await t.createTenant();
    await runner.request(job.name, 'test', late);
    await t.dataSource.query("UPDATE tenant SET status = 'suspended' WHERE id = $1", [late]);
    await finish(runner);
    const result = Object.fromEntries((await runs(job)).map(r => [r.tenantId, r.status]));
    assert.deepEqual(result, { [one]: 'failed', [two]: 'succeeded', [late]: 'skipped' });
    assert.deepEqual([...seen], [[two, 0]], 'the service read the data of that tenant');
    assert.ok((await runner.request(job.name, 'test')).length >= 3, 'without a tenant: every active tenant');
    assert.equal((await t.dataSource.query('SELECT count(*)::int AS n FROM job_run WHERE job = $1 AND tenant_id = $2', [job.name, suspended]) as { n: number }[])[0]!.n, 0);
  });
` : ''}
  it('refuses a definition that cannot work when the application starts', () => {
    const run = (): Promise<void> => Promise.resolve();
    for (const [wrong, why] of [
      [{ name: 'Bad Name' }, /job name/], [{ schedule: 'daily' }, /five fields/], [{ timeZone: 'Mars/Olympus' }, /timezone/i], [{ attempts: 0 }, /attempts/], [{ timeoutMs: 1 }, /timeoutMs/],
    ] as const) assert.throws(() => { runner.useJobs([define({ run, ...wrong })]); }, why);
    const twice = define({ run });
    assert.throws(() => { runner.useJobs([twice, twice]); }, /defined twice/);
  });

  it('lets only ${r.role} see and start jobs, and writes down who did', async () => {
    const job = define({ run: () => Promise.resolve() });
    use(job);
    const calls = [['GET', PATH], ['GET', \`\${PATH}/\${job.name}/runs\`], ['POST', \`\${PATH}/\${job.name}/run\`]] as const;
    for (const [method, path] of calls) {
      assert.equal((await t.request(method, path${none ? ', { tenant: null }' : ''})).status, 401, path);
      assert.equal((await t.request(method, path, { token: await t.${multi ? 'admin()' : "token(['ROLE_USER'])"}${none} })).status, 403, path);
    }
    const started = await t.request('POST', \`\${PATH}/\${job.name}/run\`, { token${none} });
    assert.equal(started.status, 202);
    assert.equal((started.body as { queued: number }).queued, 1);
    await finish(runner);
    const listed = (await t.request('GET', PATH, { token${none} })).body as JobView[];
    assert.deepEqual(listed.map(j => [j.name, j.lastRun?.status, j.queued]), [[job.name, 'succeeded', 0]]);
    const found = (await t.request('GET', \`\${PATH}/\${job.name}/runs?status=succeeded&limit=1\`, { token${none} })).body as JobRunView[];
    assert.ok(found[0]?.requestedBy);
    assert.equal((await t.dataSource.query("SELECT count(*)::int AS n FROM audit_log WHERE action = 'jobs.run' AND details->>'job' = $1 AND actor = $2", [job.name, found[0].requestedBy]) as { n: number }[])[0]!.n, 1);
    for (const path of ['/unknown/runs', \`/\${job.name}/runs?limit=0\`, \`/\${job.name}/runs?status=lost\`, \`/\${job.name}/runs?x=1\`]) {
      assert.equal((await t.request('GET', PATH + path, { token${none} })).status, path.startsWith('/unknown') ? 404 : 400, path);
    }${multi ? `
    assert.equal((await t.request('POST', \`\${PATH}/\${job.name}/run?tenant=\${t.tenantId}\`, { token, tenant: null })).status, 400, 'not a job for tenants');` : ''}
  });

  it('runs what is due for an external scheduler that has the token, and nothing else', async () => {
    let ran = 0;
    const [now, later] = [define({ async run() { ran += 1; } }), define({ async run() { throw new Error('not due'); } })];
    use(now, later);
    await due(now);
    const call = (headers: Record<string, string>) => t.request('POST', TRIGGER, { headers${none} });
    assert.equal((await call({})).status, 401);
    assert.equal((await call({ 'x-jobs-token': triggerToken + 'x' })).status, 401);
    assert.equal((await t.request('POST', TRIGGER, { token${none} })).status, 401, 'a user token is not enough');
    assert.equal(ran, 0);
    const res = await call({ 'x-jobs-token': triggerToken });
    assert.deepEqual([res.status, res.body], [200, { succeeded: 1, failed: 0, skipped: 0 }]);
    assert.deepEqual((await call({ 'x-jobs-token': triggerToken })).body, { succeeded: 0, failed: 0, skipped: 0 });
    assert.equal(ran, 1);
  });
});
`);
}
