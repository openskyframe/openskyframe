// Records the wall pages and snapshot replies again from the renderings the comparison in wall-contract.test.ts
// uses. Run it with `npm run record` after changing wall page markup on purpose: the diff of test/recorded/ is the review.
import { wallRenderings } from "./wall-renderings.ts";
import { recorded, writeRecording } from "./wall-recording.ts";

writeRecording(recorded, await wallRenderings());
