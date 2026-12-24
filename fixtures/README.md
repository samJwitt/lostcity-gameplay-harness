# Fixtures

`decisions/operator.json` holds 20 situations in the operator's state format, with the tool calls that would be sensible answers. They are **hand-written**, because they were made before the bridge could record anything. Replace them with cleaned recordings from real play: `pnpm fixture <recording> <fixture>` removes player names. Recorded snapshots for the tests are in `packages/core/test/fixtures/`.

Never add recordings that still contain player names, chat text or server addresses.
