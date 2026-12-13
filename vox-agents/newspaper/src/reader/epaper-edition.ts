/** Assemble a numbered edition from the existing issue sections and story elements. */
import type { IssueDocument, IssueItem, IssuePage } from "../../../src/newspaper/contracts/issue.js";
import { inlineText } from "../../../src/newspaper/contracts/issue-text.js";
import { bindReaderAction } from "./actions.js";
import { createElement } from "./dom.js";
import { renderEvidence } from "./story.js";

interface ReportPage {
  section: IssuePage;
  item: IssueItem;
  number: number;
  story: HTMLElement;
}

/** Build the title and page square shared by the front and contents rail. */
function reportLink(report: ReportPage, open: (number: number) => void, exportIssueId?: string): HTMLAnchorElement {
  const link = createElement("a", "vd-epaper-report-link");
  link.href = `#${report.story.id}`;
  const number = createElement("span", "vd-epaper-square", String(report.number));
  number.setAttribute("aria-label", `Page ${report.number}`);
  link.append(number, createElement("span", undefined, inlineText(report.item.headline)));
  if (exportIssueId) {
    bindReaderAction(link, {
      type: "follow-link",
      itemId: report.item.id,
      target: { type: "article", issueId: exportIssueId, itemId: report.item.id },
    });
  } else {
    link.addEventListener("click", event => {
      event.preventDefault();
      open(report.number);
    });
  }
  return link;
}

/** Print brief previews from the actual issue. The lead and briefs use different type sizes. */
function renderOverview(
  issue: IssueDocument,
  reports: readonly ReportPage[],
  open: (number: number) => void,
  exportIssueId?: string,
): HTMLElement {
  const overview = createElement("div", "vd-epaper-overview");
  for (const section of issue.pages) {
    const group = createElement("section", "vd-epaper-overview-group");
    const header = createElement("header", "vd-epaper-overview-heading");
    const entries = reports.filter(report => report.section === section);
    if (entries.length === 0) continue;
    header.append(createElement("h2", undefined, section.label));
    group.append(header);
    const grid = createElement("div", "vd-epaper-overview-grid");
    for (const [index, report] of entries.entries()) {
      const card = createElement("article", "vd-epaper-preview");
      if (section.hasLead && index === 0) {
        card.classList.add("vd-epaper-preview--lead");
        card.dataset.layout = section.layout;
      }
      const headline = createElement("h3");
      headline.append(reportLink(report, open, exportIssueId));
      card.append(headline);
      const summary = report.item.subheadline ?? report.item.body[0];
      const evidence = !exportIssueId && index === 0 && section.hasLead && section.layout === "analysis"
        ? report.item.evidenceTable : undefined;
      if (evidence) {
        const reading = createElement("div", "vd-epaper-preview-data");
        if (summary) reading.append(createElement("p", undefined, inlineText(summary)));
        reading.append(renderEvidence(evidence));
        card.append(reading);
      } else if (summary) {
        card.append(createElement("p", undefined, inlineText(summary)));
      }
      grid.append(card);
    }
    group.append(grid);
    overview.append(group);
  }
  return overview;
}

/** Add a numbered running head above each full report. */
function numberReport(report: ReportPage): void {
  const heading = report.story.querySelector<HTMLElement>(".vd-headline");
  if (!heading) return;
  report.story.id = `${heading.id}-report`;
  const running = createElement("div", "vd-epaper-running");
  running.append(createElement("span", undefined, report.section.label),
    createElement("span", "vd-epaper-square", String(report.number)));
  running.lastElementChild?.setAttribute("aria-label", `Page ${report.number}`);
  heading.before(running);
}

/** Keep the front useful in the game and page through reports inside the browser reader. */
export function mountEpaperEdition(
  issue: IssueDocument,
  publication: HTMLElement,
  pageElements: ReadonlyMap<string, HTMLElement>,
  itemById: ReadonlyMap<string, IssueItem>,
  selectSection: (id: string, announce: boolean) => void,
  viewport: HTMLElement | null,
): { sectionChanged(id: string): void; focusArticle(itemId: string): boolean } | undefined {
  const frontId = issue.pages[0].id;
  const reports: ReportPage[] = [];
  const lists = new Map<string, HTMLElement>();
  for (const section of issue.pages) {
    const list = pageElements.get(section.id)?.querySelector<HTMLElement>(".vd-storylist");
    if (!list) continue;
    lists.set(section.id, list);
    for (const story of list.querySelectorAll<HTMLElement>("article[data-item-id]")) {
      const item = itemById.get(story.dataset.itemId ?? "");
      if (!item) continue;
      const report = { section, item, story, number: reports.length + 2 };
      numberReport(report);
      reports.push(report);
    }
  }
  const overview = renderOverview(issue, reports, open, viewport ? undefined : issue.issueId);
  lists.get(frontId)?.before(overview);
  if (!viewport) return undefined;

  const rails = new Map<string, HTMLElement>();
  for (const [id, list] of lists) {
    const rail = createElement("nav", "vd-epaper-contents");
    rail.setAttribute("aria-label", "Contents");
    rail.append(createElement("strong", undefined, "Contents"));
    for (const report of reports) {
      const link = reportLink(report, open);
      link.dataset.reportPage = String(report.number);
      rail.append(link);
    }
    const reading = createElement("div", "vd-epaper-reading");
    list.before(reading);
    reading.append(rail, list);
    rails.set(id, reading);
  }

  const controls = createElement("nav", "vd-epaper-controls");
  controls.setAttribute("aria-label", "Edition pages");
  const pager = createElement("div", "vd-epaper-pager");
  const position = createElement("span", "vd-epaper-position");
  position.setAttribute("aria-live", "polite");
  const ticks = createElement("span", "vd-epaper-ticks");
  ticks.setAttribute("aria-hidden", "true");
  const indices = Array.from({ length: reports.length + 1 }, () => createElement("i"));
  ticks.append(...indices);

  let current = 1;
  let size = 0;
  const front = control("Front", () => open(1));
  const prev = control("‹", () => open(current - 1), "Previous page");
  const next = control("›", () => open(current + 1), "Next page");
  const resize = control("Aa", () => {
    size = (size + 1) % 4;
    publication.style.setProperty("--vd-epaper-scale", String(1 + size * 0.115));
    resize.setAttribute("aria-label", `Text size ${size + 1} of 4. Change text size`);
  }, "Text size 1 of 4. Change text size");
  pager.append(prev, position, next);
  controls.append(front, pager, ticks, resize);
  publication.append(controls);

  /** Build a local page or text-size control without changing the issue action protocol. */
  function control(label: string, action: () => void, accessibleName?: string): HTMLButtonElement {
    const button = createElement("button", "vd-epaper-key", label);
    button.type = "button";
    if (accessibleName) button.setAttribute("aria-label", accessibleName);
    button.addEventListener("click", action);
    return button;
  }

  /** Select the report's section, reveal its page, and place focus on the visible headline. */
  function open(number: number, announce = true): void {
    if (number < 1 || number > reports.length + 1) return;
    const report = reports[number - 2];
    const target = report?.section.id ?? frontId;
    selectSection(target, announce);
    show(number);
    const heading = report?.story.querySelector<HTMLElement>(".vd-headline") ??
      pageElements.get(target)?.querySelector<HTMLElement>(".vd-epaper-overview h2");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus({ preventScroll: true });
    }
    if (viewport) viewport.scrollTop = 0;
  }

  /** Swap the visible report and keep page controls and the contents highlight in sync. */
  function show(number: number): void {
    current = number;
    overview.hidden = number !== 1;
    for (const [id, reading] of rails) reading.hidden = number === 1 && id === frontId;
    for (const report of reports) report.story.hidden = report.number !== number;
    for (const link of publication.querySelectorAll<HTMLElement>("[data-report-page]")) {
      if (link.dataset.reportPage === String(number)) link.setAttribute("aria-current", "page");
      else link.removeAttribute("aria-current");
    }
    front.disabled = number === 1;
    prev.disabled = number === 1;
    next.disabled = number === reports.length + 1;
    position.textContent = `Page ${number} / ${reports.length + 1}`;
    indices.forEach((tick, index) => { tick.classList.toggle("vd-epaper-tick--on", index + 1 === number); });
  }

  return {
    /** Opening a section selects its first report; Front returns to the edition overview. */
    sectionChanged(id: string): void {
      show(id === frontId ? 1 : reports.find(report => report.section.id === id)?.number ?? 1);
    },
    /** Reveal the exact report when another issue links to it. */
    focusArticle(itemId: string): boolean {
      const report = reports.find(candidate => candidate.item.id === itemId);
      if (!report) return false;
      open(report.number, false);
      return true;
    },
  };
}
