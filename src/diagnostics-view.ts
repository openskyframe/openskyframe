// The Diagnostics page of administration: the sections and fields of the Diagnostics report, with the report to download.
import { adminPage, escapeHtml } from "./admin-view.ts";
import { diagnosticsPaths, type DiagnosticsField } from "./diagnostics-fields.ts";
import { oneLine, type Diagnostics } from "./diagnostics.ts";

function fieldList(fields: readonly DiagnosticsField[]) {
  return `<dl>${fields.map(({ name, value }) => `
      <dt>${escapeHtml(oneLine(name))}</dt>
      <dd>${escapeHtml(oneLine(value))}</dd>`).join("")}
    </dl>`;
}

/** The Diagnostics page: the same sections and fields as the report, with the report to download. */
export function diagnosticsPage({ notice, sections }: Diagnostics) {
  return adminPage("Diagnostics", `
    <p>What this installation is running and has been doing, without household content or secrets.
      <a href="${diagnosticsPaths.report}">Download the diagnostics report</a> to attach it to a problem report.</p>
    ${notice ? `<p class="error" role="alert">${escapeHtml(notice)}</p>` : ""}
    ${sections.map(({ title, fields, items }) => `
    <h2>${escapeHtml(oneLine(title))}</h2>
    ${fields ? fieldList(fields) : ""}
    ${items?.length === 0 ? "<p>None.</p>" : ""}
    ${items?.length ? `<ul class="diagnostics-items">${items.map((item) => `<li>${fieldList(item)}</li>`).join("")}</ul>` : ""}`).join("")}
    <p class="actions"><a href="/admin">Return to administration</a></p>`);
}
