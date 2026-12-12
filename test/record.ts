// Records the wall pages, the snapshot replies and the change replies again from the renderings the comparison in
// wall-contract.test.ts uses. Run it with `npm run record` after changing wall page markup or a reply on purpose:
// the diff of test/recorded/ is the review.
// It also records the schema of a new household database after all migrations, which schema-version.test.ts
// compares, and the database at the current schema version when none is recorded yet, which every later migration is
// tried on: run it after adding a migration. A migration that has been merged never changes, and neither does a
// recorded database.
import { newDatabaseDump, writeSchemaRecording, writeVersionRecording } from "./database-recording.ts";
import { wallRenderings } from "./wall-renderings.ts";
import { recorded, writeRecording } from "./wall-recording.ts";

writeRecording(recorded, await wallRenderings());
writeSchemaRecording(newDatabaseDump());
writeVersionRecording();
