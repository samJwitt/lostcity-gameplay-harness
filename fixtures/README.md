# Fixtures

`decisions/operator.json` holds 20 situations in the operator's state format, with the tool calls that would be sensible answers. They are **hand-written**, because they were made before the bridge could record anything. `decisions/recorded.json` holds 30 more from play: the first 22 from a real server, the rest from the simulated game, each cut down to the last state. `pnpm sim decide` asks the model all 50. Add a situation whenever the model chooses badly.

`pnpm fixture <recording> <fixture>` turns a recording into a fixture without player names. Recorded snapshots for the tests are in `packages/core/test/fixtures/`.

Never add recordings that still contain player names, chat text or server addresses.
