/** Printed office and message fields for Telegram Form. */
import type { IssueDocument, IssueItem } from "../../../src/newspaper/contracts/issue.js";
import { createElement, paragraphsToText } from "./dom.js";

/** Pair a preprinted field label with its typewritten value. */
function cableField(label: string, value: string | number): HTMLElement {
  const field = createElement("span", "vd-cable-field");
  field.append(
    createElement("span", "vd-cable-label", label),
    createElement("b", undefined, String(value)),
  );
  return field;
}

/** Build the issue's filing box and its ordinary or priority receiving stamp. */
export function renderCableOffice(issue: IssueDocument): HTMLElement {
  const front = issue.pages[0];
  const office = createElement("div", "vd-cable-office");
  const fields = createElement("div", "vd-cable-filing");
  fields.append(cableField("Issue", issue.cutoff.label), cableField("Msgs.", front?.itemIds.length ?? 0));
  const stamp = createElement("div", "vd-cable-stamp", front?.layout === "breaking" ? "Priority" : "Received");
  stamp.append(createElement("small", undefined, "Cable Office"));
  office.append(fields, createElement("span", "vd-cable-label", "Office stamp"), stamp);
  if (front?.layout === "breaking") office.classList.add("vd-cable-office--priority");
  return office;
}

/** File a dispatch using its real observation turn, reading order, and prose length. */
export function renderCableFields(item: IssueItem, number: number, priority: boolean): HTMLElement {
  const fields = createElement("div", "vd-cable-fields");
  fields.append(
    cableField("Turn", item.observedTurn ?? "Undated"),
    cableField("No.", number),
    cableField("Words", paragraphsToText(item.body).match(/\S+/g)?.length ?? 0),
  );
  if (priority) {
    const field = cableField("Service", "Priority");
    field.classList.add("vd-cable-field--priority");
    fields.append(field);
  }
  return fields;
}
