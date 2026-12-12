# Golden fixtures

`blog.ir.json` is the canonical IR (spans and sources removed) of `tests/fixtures/dialects/equivalent/blog.{jdl,gdl}`. Regenerate after an intended IR change with `UPDATE_GOLDEN=1 npm test` and review the diff.

`nest/demo-store.files.json` lists every file the NestJS generator writes for `tests/fixtures/generator/demo-store` with its ownership and sha256. Any template change shows up here: run `UPDATE_GOLDEN=1 npm test`, then review the generated project itself (`stackfoundry generate --config tests/fixtures/generator/demo-store/config/stackfoundry.config.yaml --out /tmp/demo-store`), because the hashes only say *that* something changed. The `generated-app` CI job builds and tests that project against PostgreSQL.
