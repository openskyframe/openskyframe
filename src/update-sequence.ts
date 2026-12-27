// The update sequence, which the update command runs end to end, the same on every installation path: stop the
// server; with the installed version, prepare the update; install the new version and start it; check its health,
// expecting the new version and its schema version; and complete the update. When the new version is not installed,
// does not start (a failed migration included) or fails its health check: stop it, install the previous version,
// roll the update back with it, giving the reason, and start it. When preparing fails, the existing version is
// started again.
//
// Stopping, installing, starting and checking health are the four parts of an installation path's install step,
// which the sequence names one at a time and does by no means of its own. The sequence is asked for the next part
// and told the result of the last one, by a caller that performs it or by the update command run from Node, which
// performs it through the install step it is given. Each question is answered by a fresh invocation of the command
// of the version installed at that moment, and where the update stands is kept in the data directory, never in a
// process: so the version being left prepares and rolls back, and the new version completes and names the schema
// version to expect of itself.
import { readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { diagnosticsTime, holdsTable, type DiagnosticsField, type DiagnosticsSectionSource } from "./diagnostics-fields.ts";
import { writeWhole } from "./part-written-file.ts";
import { prepareUpdateRecords, readUpdateHold, updateEndingCommands, updateHeld, updateRolledBackReasons, type UpdateRolledBackReason } from "./updates.ts";

/** The record of where an update under the update command stands, kept in the data directory until it is finished. */
export const updateProgressFile = "update-progress.json";

/** The parts of an installation path's install step, which the sequence names one at a time. */
export const installStepParts = ["stop", "install", "start", "check-health"] as const;

export type InstallStepPartName = typeof installStepParts[number];

/** A version as the update command is told it: one word, so that it stays one word in every line printed. */
export const versionPattern = /^[0-9A-Za-z][0-9A-Za-z.+_-]{0,63}$/;

export type InstallStepPart =
  | { part: "stop" }
  | { part: "install"; version: string }
  | { part: "start" }
  | { part: "check-health"; version: string; schemaVersion: number };

export type InstallStepPartResult = "succeeded" | "failed";

/**
 * An installation path's install step, as the update command calls it from Node: its four parts, each of which says
 * whether it succeeded, and how the path runs the command-line entry point of the version installed at the moment.
 */
export interface InstallStep {
  stop(): Promise<boolean>;
  install(version: string): Promise<boolean>;
  start(): Promise<boolean>;
  /** Runs the health command against the running server, expecting a version and a schema version. */
  checkHealth(expected: { version: string; schemaVersion: number }): Promise<boolean>;
  /** Runs the command-line entry point of the version installed now, with these arguments. */
  command(args: readonly string[]): Promise<{ status: number; output: string }>;
}

/**
 * Where an update stands: the stage it is at, the version being updated to, the version being left once it is
 * known, the reason the update is rolled back, the line preparing ended with when the update was not started, and
 * the schema version the new version expects of itself, once named.
 */
const stages = [
  "stopping", "preparing", "installing", "starting", "checking", "completing", "stopping-new", "reinstalling", "rolling-back", "restarting",
] as const;

type Stage = typeof stages[number];

interface Progress {
  to: string;
  stage: Stage;
  left?: string;
  reason?: UpdateRolledBackReason;
  notStarted?: string;
  schemaVersion?: number;
}

/** The stages at which the sequence waits for the result of a part, and the part it waits for. */
const waitsFor: Partial<Record<Stage, InstallStepPartName>> = {
  stopping: "stop", installing: "install", starting: "start", checking: "check-health",
  "stopping-new": "stop", reinstalling: "install", restarting: "start",
};

function readProgress(directory: string): Progress | undefined | "unreadable" {
  let text;
  try {
    text = readFileSync(join(directory, updateProgressFile), "utf8");
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT") return undefined;
    return "unreadable";
  }
  try {
    const { to, stage, left, reason, notStarted, schemaVersion } = JSON.parse(text) as Record<string, unknown>;
    if (typeof to !== "string" || !stages.includes(stage as Stage)) return "unreadable";
    return {
      to, stage: stage as Stage,
      ...(typeof left === "string" ? { left } : {}),
      ...(typeof reason === "string" && Object.hasOwn(updateRolledBackReasons, reason) ? { reason: reason as UpdateRolledBackReason } : {}),
      ...(typeof notStarted === "string" ? { notStarted } : {}),
      ...(typeof schemaVersion === "number" ? { schemaVersion } : {}),
    };
  } catch {
    return "unreadable";
  }
}

/**
 * Whether an update command run is under way in a data directory, for diagnostics: its stage and the version it
 * installs, fixed fields only, and nothing else of the file. Nothing when none is under way.
 */
export function updateInProgress(directory: string): { stage: string; to: string } | "unreadable" | undefined {
  const progress = readProgress(directory);
  if (progress === undefined || progress === "unreadable") return progress;
  return { stage: progress.stage, to: progress.to };
}

/**
 * The update's section of diagnostics: whether an update is unfinished or under the update command now, its stage
 * and the version it installs, fixed fields only, and how the last update ended.
 */
export const updateDiagnostics: DiagnosticsSectionSource = {
  title: "Last update",
  read(database, { directory }) {
    const fields: DiagnosticsField[] = [{ name: "Unfinished update", value: readUpdateHold(directory) ? "yes" : "no" }];
    const progress = updateInProgress(directory);
    fields.push({ name: "Update in progress", value: progress === undefined ? "no" : progress === "unreadable" ? "yes, unreadable" : "yes" });
    if (progress !== undefined && progress !== "unreadable") {
      fields.push(
        { name: "Update in progress stage", value: progress.stage },
        { name: "Update in progress to version", value: versionPattern.test(progress.to) ? progress.to : "not a version" },
      );
    }
    const last = holdsTable(database, "update_records") ? prepareUpdateRecords(database).latest() : undefined;
    if (!last) return [...fields, { name: "Outcome", value: "none recorded" }];
    return [
      ...fields,
      { name: "Outcome", value: last.outcome },
      { name: "From version", value: last.from.version },
      { name: "From schema version", value: last.from.schemaVersion },
      ...(last.outcome === "completed" ? [{ name: "To version", value: last.to.version }, { name: "To schema version", value: last.to.schemaVersion }] : []),
      { name: "Recorded at", value: diagnosticsTime(last.recordedAt) },
      ...(last.outcome === "completed" ? [] : [{ name: "Reason", value: last.reason }]),
      ...(last.outcome === "not-started" && last.backupFailureReason ? [{ name: "Backup failure reason", value: last.backupFailureReason }] : []),
    ];
  },
};

/** Writes where the update stands, owner-only and whole, so that it is never half there. */
async function writeProgress(directory: string, progress: Progress) {
  await writeWhole(join(directory, updateProgressFile), { replacing: true }, (file) => file.writeFile(JSON.stringify(progress) + "\n"));
  return progress;
}

function removeProgress(directory: string) {
  rmSync(join(directory, updateProgressFile), { force: true });
}

export interface UpdateQuestion {
  directory: string;
  /** The version the update installs. */
  to: string;
  /** The result of the part named last, when the caller performed it. */
  told?: { part: InstallStepPartName; result: InstallStepPartResult };
  /** The version installed now, which answers the question. */
  version: string;
  /** The schema version the version installed now expects. */
  schemaVersion: number;
  /** Runs one of the installed version's own commands: prepare, complete or roll back an update. */
  run(args: readonly string[]): Promise<{ status: number; output: string }>;
}

/**
 * The answer to one question: the lines printed as steps start and end, then either the part to perform next, or
 * that the update is finished, with its outcome in one line, or that the command stopped with the update not
 * finished, with the reason and what to run next in one line.
 */
export type UpdateAnswer = { lines: string[] } & (
  | { next: InstallStepPart }
  | { finished: string; status: number }
  | { stopped: string }
);

const startLines: Record<InstallStepPartName, (part: InstallStepPart) => string> = {
  stop: () => "Stopping the server.",
  install: (part) => `Installing version ${part.part === "install" ? part.version : ""}.`,
  start: () => "Starting the server.",
  "check-health": (part) => part.part === "check-health"
    ? `Checking the health of the server, expecting version ${part.version} at schema version ${part.schemaVersion}.`
    : "",
};

/**
 * Answers one question about the update to a version: told the result of the part named last, or nothing when
 * the update starts or is asked again, it runs the steps that follow and names the next part, or says the update is
 * finished. Asked again without a result, it names the part it waits for again, and a step that was interrupted
 * before it named the next part is run again.
 */
export async function askUpdate({ directory, to, told, version, schemaVersion, run }: UpdateQuestion): Promise<UpdateAnswer> {
  const lines: string[] = [];
  const read = readProgress(directory);
  if (read === "unreadable") {
    return { lines, stopped: `The record of the update under way, ${updateProgressFile} in the data directory, cannot be read. Nothing was changed.` };
  }
  let progress: Progress;
  if (!read) {
    if (told) return { lines, stopped: `No update is under way to take the result of the part ${told.part}. Nothing was changed.` };
    if (updateHeld(directory)) {
      return {
        lines, status: 1,
        finished: `An update is unfinished. End it with ${updateEndingCommands.complete} or ${updateEndingCommands.rollBack} before updating again. Nothing was changed.`,
      };
    }
    progress = await writeProgress(directory, { to, stage: "stopping" });
  } else {
    progress = read;
  }
  if (progress.to !== to) {
    return { lines, stopped: `An update to version ${progress.to} is under way. Run the update to version ${progress.to} to go on with it. Nothing was changed.` };
  }
  const waited = waitsFor[progress.stage];
  if (told && told.part !== waited) {
    return {
      lines,
      stopped: waited
        ? `The update waits for the result of the part ${waited}, and the result of the part ${told.part} was given. Nothing was changed.`
        : `The update waits for no result. Run the update to version ${to} without one to go on with it. Nothing was changed.`,
    };
  }
  let result = told?.result;
  const left = () => progress.left ?? version;
  const save = async (next: Progress) => {
    progress = await writeProgress(directory, next);
  };
  const name = (part: InstallStepPart): UpdateAnswer => {
    lines.push(startLines[part.part](part));
    return { lines, next: part };
  };
  const rollBackBecause = (reason: UpdateRolledBackReason) => save({ ...progress, stage: "stopping-new", reason });
  const finish = (status: number, outcome: string): UpdateAnswer => {
    removeProgress(directory);
    return { lines, status, finished: outcome };
  };
  const rollBackNext = () => `install version ${left()}, run ${updateEndingCommands.rollBack} --reason ${progress.reason} with it, and start the server`;

  for (;;) {
    const outcome = result;
    result = undefined;
    switch (progress.stage) {
      case "stopping":
        if (!outcome) return name({ part: "stop" });
        if (outcome === "failed") {
          lines.push("The server could not be stopped.");
          return finish(1, "The update was not started, because the server could not be stopped. Nothing was changed.");
        }
        lines.push("The server is stopped.");
        await save({ ...progress, stage: "preparing", left: version });
        break;
      case "preparing": {
        lines.push(`Preparing the update with version ${left()}.`);
        // A hold here was placed by this update's own preparing, which was interrupted before it named the next part.
        const prepared = updateHeld(directory)
          ? { status: 0, output: "The update is already prepared." }
          : await run(["prepare-update"]);
        lines.push(prepared.output);
        if (prepared.status === 0) await save({ ...progress, stage: "installing" });
        else await save({ ...progress, stage: "restarting", notStarted: prepared.output });
        // The server is started again whether or not the update was prepared.
        break;
      }
      case "installing":
        if (!outcome) return name({ part: "install", version: to });
        if (outcome === "failed") {
          lines.push(`Version ${to} could not be installed.`);
          await rollBackBecause("new-version-not-installed");
          break;
        }
        lines.push(`Version ${to} is installed.`);
        await save({ ...progress, stage: "starting" });
        break;
      case "starting":
        if (!outcome) return name({ part: "start" });
        if (outcome === "failed") {
          lines.push("The server could not be started.");
          await rollBackBecause("new-version-did-not-start");
          break;
        }
        lines.push("The server is started.");
        // Named by the new version, which expects its own schema version.
        await save({ ...progress, stage: "checking", schemaVersion });
        break;
      case "checking":
        if (!outcome) return name({ part: "check-health", version: to, schemaVersion: progress.schemaVersion ?? schemaVersion });
        if (outcome === "failed") {
          lines.push("The server failed its health check.");
          await rollBackBecause("health-check-failed");
          break;
        }
        lines.push("The server passes its health check.");
        await save({ ...progress, stage: "completing" });
        break;
      case "completing": {
        // No hold here means the update was ended outside the sequence since completing failed, with one of the
        // commands that end an update run by hand, or that this update's own completing was interrupted after it.
        if (!updateHeld(directory)) {
          return finish(1, `No update hold is in place: the update to version ${to} was ended outside the update command, with `
            + `${updateEndingCommands.complete} or ${updateEndingCommands.rollBack}. The Updates section of administration says how it ended.`);
        }
        lines.push(`Completing the update with version ${version}.`);
        const completed = await run([updateEndingCommands.complete]);
        lines.push(completed.output);
        // Where the update stands is kept, so that the update run again completes it.
        if (completed.status !== 0) {
          return {
            lines,
            stopped: `The update to version ${to} could not be completed. The update hold is still in place: run the update to version ${to} `
              + `again to go on with it, or end it with ${updateEndingCommands.complete} or ${updateEndingCommands.rollBack}, then run the `
              + `update to version ${to} again to finish.`,
          };
        }
        return finish(0, `The update from version ${left()} to version ${to} is completed.`);
      }
      case "stopping-new":
        if (!outcome) return name({ part: "stop" });
        if (outcome === "failed") {
          lines.push("The server could not be stopped.");
          return {
            lines,
            stopped: `Version ${to} could not be stopped, so the update was not rolled back. The update hold is still in place: run the update to `
              + `version ${to} again to go on with the roll back, or stop the server, ${rollBackNext()}.`,
          };
        }
        lines.push("The server is stopped.");
        await save({ ...progress, stage: "reinstalling" });
        break;
      case "reinstalling":
        if (!outcome) return name({ part: "install", version: left() });
        if (outcome === "failed") {
          lines.push(`Version ${left()} could not be installed.`);
          return {
            lines,
            stopped: `Version ${left()} could not be installed again, so the update was not rolled back. The update hold is still in place: run the `
              + `update to version ${to} again to go on with the roll back, or ${rollBackNext()}.`,
          };
        }
        lines.push(`Version ${left()} is installed.`);
        await save({ ...progress, stage: "rolling-back" });
        break;
      case "rolling-back": {
        const reason = progress.reason ?? "update-interrupted";
        lines.push(`Rolling back the update with version ${version}, giving the reason ${reason}.`);
        // No hold here means this update's own roll back was interrupted before it named the next part.
        const rolledBack = updateHeld(directory)
          ? await run([updateEndingCommands.rollBack, "--reason", reason])
          : { status: 0, output: "The update is already rolled back." };
        lines.push(rolledBack.output);
        if (rolledBack.status !== 0) {
          return {
            lines,
            stopped: `The update to version ${to} could not be rolled back. The update hold is still in place: run the update to version ${to} `
              + `again to go on with the roll back, or ${rollBackNext()}.`,
          };
        }
        await save({ ...progress, stage: "restarting" });
        break;
      }
      case "restarting":
        if (!outcome) return name({ part: "start" });
        if (outcome === "failed") {
          lines.push("The server could not be started.");
          const ended = progress.notStarted !== undefined
            ? `The update to version ${to} was not started, and version ${left()} could not be started again. No update hold is in place`
            : `The update to version ${to} was rolled back, and version ${left()} could not be started. The update hold is removed`;
          return { lines, stopped: `${ended}: run the update to version ${to} again to start it, or start the server.` };
        }
        lines.push("The server is started.");
        if (progress.notStarted !== undefined) return finish(1, `${progress.notStarted} Version ${left()} is running again.`);
        return finish(1, `The update to version ${to} was rolled back. ${updateRolledBackReasons[progress.reason ?? "update-interrupted"]} `
          + `Version ${left()} is running again.`);
    }
  }
}

/** The line that names the next part, as a caller reads it. */
export function nextPartLine(part: InstallStepPart) {
  if (part.part === "install") return `next-part: install ${part.version}`;
  if (part.part === "check-health") return `next-part: check-health ${part.version} ${part.schemaVersion}`;
  return `next-part: ${part.part}`;
}

/** The line that says the update is finished, before its outcome. */
export const finishedPrefix = "finished: ";

/** The line that says the command stopped with the update not finished, before the reason and what to run next. */
export const stoppedPrefix = "stopped: ";

function readNextPartLine(line: string): InstallStepPart | undefined {
  const named = line.match(/^next-part: (stop|start|install (\S+)|check-health (\S+) (\d+))$/);
  if (!named) return undefined;
  if (named[2] !== undefined) return { part: "install", version: named[2] };
  if (named[3] !== undefined) return { part: "check-health", version: named[3], schemaVersion: Number(named[4]) };
  return { part: named[1] as "stop" | "start" };
}

async function perform(step: InstallStep, part: InstallStepPart) {
  try {
    if (part.part === "stop") return await step.stop();
    if (part.part === "install") return await step.install(part.version);
    if (part.part === "start") return await step.start();
    return await step.checkHealth({ version: part.version, schemaVersion: part.schemaVersion });
  } catch {
    return false;
  }
}

/** More questions than any update asks: one for each part of the longer branch, and the first. */
const mostQuestions = 16;

/**
 * Runs the update to a version from Node, through an installation path's install step: it asks the command of the
 * version installed at each moment for the next part, performs it, and tells the result, until the update is
 * finished. It holds no order of its own: every decision is the sequence's.
 */
export async function updateThrough(step: InstallStep, to: string): Promise<{ status: number; output: string }> {
  const lines: string[] = [];
  let told: string[] = [];
  for (let question = 0; question < mostQuestions; question++) {
    let answer;
    try {
      answer = await step.command(["update", "--to", to, ...told]);
    } catch {
      return { status: 1, output: [...lines, `The update command of the installed version could not be run. Run the update to version ${to} again to go on with it.`].join("\n") };
    }
    const answered = answer.output.split("\n");
    const last = answered.pop() ?? "";
    lines.push(...answered);
    const next = readNextPartLine(last);
    if (!next) {
      const finished = last.startsWith(finishedPrefix);
      const said = finished ? last.slice(finishedPrefix.length) : last.startsWith(stoppedPrefix) ? last.slice(stoppedPrefix.length) : last;
      return { status: finished && answer.status === 0 ? 0 : answer.status || 1, output: [...lines, said].join("\n") };
    }
    told = ["--part", next.part, "--result", await perform(step, next) ? "succeeded" : "failed"];
  }
  return { status: 1, output: [...lines, `The update command named more parts than an update has. Run the update to version ${to} again to go on with it.`].join("\n") };
}
