/** Story DOM construction and vote presentation shared by reader and export modes. */
import type {
  EvidenceTable,
  IssueItem,
  IssuePage,
} from "../../../src/newspaper/contracts/issue.js";
import { inlineText } from "../../../src/newspaper/contracts/issue-text.js";
import type { RendererFamily } from "../../../src/newspaper/contracts/design.js";
import type { VoteValue } from "../../../src/newspaper/contracts/reader.js";
import { getNewspaperAsset, getNewspaperVoteIconPair } from "../../../src/newspaper/renderer/assets.js";
import type { DesignRendering } from "../../../src/newspaper/renderer/design-rendering.js";
import { bindReaderAction } from "./actions.js";
import { renderCableFields } from "./telegram-form.js";
import {
  appendInlineNodes,
  appendParagraphs,
  createElement,
  resolveAssetUrl,
} from "./dom.js";

/** Values needed to render a story without owning reader state or lifecycle. */
export interface StoryRenderContext {
  instancePrefix: string;
  designId: RendererFamily;
  rendering: DesignRendering;
  issueTurn: number;
  assetBaseUrl: string;
  vote: VoteValue;
  voteStyle?: string;
  messageNumber?: number;
  panelNumber?: number;
  indexNumber?: number;
  feedAccount?: { designId: string; publicationTitle: string; issueTurn: number };
}

// Specific subjects take precedence over geographic scope for the headline icon.
const storyTopicLabels = {
  military: "Military",
  congress: "Congress",
  science: "Science",
  religion: "Religion",
  culture: "Culture",
  trade: "Trade",
  economy: "Economy",
  cities: "Cities",
  domestic: "Domestic",
  international: "International",
  politics: "Politics",
} as const;

const feedAccounts: Readonly<Record<string, readonly [string, string]>> = {
  military: ["Frontline Watch", "frontlinewatch"],
  congress: ["Congress Floor", "congressfloor"],
  science: ["Eureka Desk", "eurekadesk"],
  religion: ["Pilgrim Road", "pilgrimroad"],
  culture: ["Culture Circuit", "culturecircuit"],
  trade: ["Trade Winds", "tradewinds"],
  economy: ["Treasury Ledger", "treasuryledger"],
  cities: ["Growing Cities", "growingcities"],
  domestic: ["Home Affairs", "homeaffairs"],
  international: ["Envoy Report", "envoyreport"],
  politics: ["Council Chamber", "councilchamber"],
};

/** Build one story with the layout chosen by its page. */
export function renderStory(
  item: IssueItem,
  page: IssuePage,
  lead: boolean,
  context: StoryRenderContext,
): HTMLElement {
  const { instancePrefix, designId, rendering, assetBaseUrl, vote } = context;
  const feed = designId === "feed";
  const article = createElement(
    "article",
    `vd-story ${lead ? "vd-story--lead" : "vd-story--brief"}`,
  );
  article.dataset.itemId = item.id;
  const headingId = `${instancePrefix}-heading-${page.id}-${item.id}`;
  article.setAttribute("aria-labelledby", headingId);

  if (feed && !context.feedAccount) article.append(renderAvatar(item));
  if (rendering.storyTurn === "date-box") {
    const date = createElement("div", "vd-almanack-date");
    if (item.observedTurn === undefined) date.textContent = "Undated";
    else date.append(createElement("span", undefined, "Turn"), createElement("b", undefined, String(item.observedTurn)));
    article.append(date);
  }
  if (rendering.storyTurn === "docket") {
    const date = item.observedTurn === undefined ? "Undated" : `Turn ${item.observedTurn}`;
    article.append(createElement("div", "vd-dispatch-docket", date));
  }

  const content = createElement("div", "vd-story-content");
  if (context.feedAccount) article.append(renderFeedAccount(item, assetBaseUrl, context.feedAccount));
  if (context.indexNumber !== undefined) {
    const label = createElement("p", "vd-index-kicker");
    label.append(createElement("b", undefined, String(context.indexNumber)));
    const topic = getStoryTopic(item.tags)?.[1];
    if (topic) label.append(createElement("span", undefined, topic));
    content.append(label);
  }
  if (context.panelNumber !== undefined) {
    const caption = createElement("div", "vd-comic-caption");
    const number = createElement("span", "vd-comic-number", String(context.panelNumber));
    number.setAttribute("aria-hidden", "true");
    caption.append(number);
    const [topic, label] = getStoryTopic(item.tags) ?? [];
    if (topic && label) {
      article.dataset.topic = topic;
      caption.append(createElement("span", "vd-comic-topic", label));
    }
    content.append(caption);
  }
  if (context.messageNumber !== undefined) {
    content.append(renderCableFields(item, context.messageNumber, lead && page.layout === "breaking"));
  }
  // A register entry has two cells: its heading and its account.
  const registerEntries = rendering.registerEntries;
  const registerEntry = registerEntries !== undefined
    && (!registerEntries.briefsOnly || !lead)
    && (!registerEntries.pageLayouts || registerEntries.pageLayouts.includes(page.layout));
  // Evidence belongs to any analysis story. Leads use the two-column treatment; briefs and register entries stack it below.
  const analysisEvidence = page.layout === "analysis" ? item.evidenceTable : undefined;
  const analysisLead = lead && analysisEvidence !== undefined && !registerEntry;
  const evidenceFirst = rendering.evidenceFirst === true && analysisLead;
  const headingGroup = registerEntry ? createElement("div", "vd-register-heading") : content;
  const analysisMain = analysisLead ? createElement("div", "vd-column-main") : null;
  const credits = evidenceFirst && analysisMain ? analysisMain : headingGroup;
  const turn = item.observedTurn;
  const storyTurn = rendering.storyTurn;
  // A brief heading cell keeps the address, headline, and turn together.
  const headlineBlock = rendering.briefHeadingCell === true && !lead
    ? createElement("div", "vd-teletext-heading")
    : headingGroup;
  if (headlineBlock !== headingGroup) headingGroup.append(headlineBlock);
  if (storyTurn === "dateline") headlineBlock.append(renderDateline(item, context.issueTurn));
  if (turn !== undefined && (storyTurn === "before-entry" || storyTurn === "before-headline")) {
    // A before-entry brief mounts its turn in the content, ahead of any register heading and account.
    const target = storyTurn === "before-entry" && !lead ? content : headlineBlock;
    target.append(renderStoryTurn(turn));
  }
  const heading = createElement("h2", "vd-headline");
  heading.id = headingId;
  if (rendering.headlineTopicMark) {
    heading.append(renderStoryTopic(item.tags));
  }
  appendInlineNodes(heading, item.headline, item.id, bindReaderAction);
  headlineBlock.append(heading);
  if (turn !== undefined && storyTurn === "after-headline") headlineBlock.append(renderStoryTurn(turn));

  if (item.subheadline) {
    const subheadline = createElement("p", "vd-deck");
    appendInlineNodes(subheadline, item.subheadline, item.id, bindReaderAction);
    credits.append(subheadline);
  }

  if (item.byline) {
    const byline = createElement("p", "vd-byline");
    if (context.feedAccount) byline.classList.add("vd-feed-credit");
    appendInlineNodes(byline, item.byline, item.id, bindReaderAction);
    credits.append(byline);
  }

  const prose = createElement("div", "vd-prose");
  appendParagraphs(prose, item.body, item.id, bindReaderAction);
  const footer = renderStoryFooter(item, vote, designId, assetBaseUrl, context.voteStyle, context.feedAccount !== undefined);
  if (storyTurn === "footer" && turn !== undefined) {
    footer.prepend(createElement("span", "vd-story-turn", `Observed on turn ${turn}`));
  }
  if (rendering.footerTopicMark) footer.querySelector(".vd-votes")?.before(renderStoryTopic(item.tags));
  const pictureSheet = rendering.leadCover === "side-panel";
  const cover = lead && rendering.leadCover !== undefined;
  const image = renderStoryImage(item, assetBaseUrl);
  const figure = cover ? null : image;

  if (context.feedAccount) {
    content.append(prose);
    if (figure) content.append(figure);
    if (analysisEvidence) content.append(renderEvidence(analysisEvidence, null, "bars"));
    content.append(footer);
  } else if (lead && page.layout === "breaking" && figure && !registerEntry) {
    const columns = createElement("div", "vd-breaking-columns");
    const main = createElement("div", "vd-column-main");
    main.append(prose, footer);
    columns.append(main, figure);
    content.append(columns);
  } else if (analysisLead && analysisMain && analysisEvidence) {
    const columns = createElement("div", "vd-analysis-columns");
    analysisMain.append(prose);
    if (evidenceFirst && figure) analysisMain.append(figure);
    analysisMain.append(footer);
    const evidence = renderEvidence(analysisEvidence, evidenceFirst ? null : figure, rendering.evidenceMarks);
    if (evidenceFirst) columns.append(evidence, analysisMain);
    else columns.append(analysisMain, evidence);
    content.append(columns);
  } else {
    const account = registerEntry ? createElement("div", "vd-register-account") : content;
    account.append(prose);
    if (figure) account.append(figure);
    // A brief stacks its evidence in the account, which also keeps a register entry's cells intact.
    if (analysisEvidence) account.append(renderEvidence(analysisEvidence, null));
    account.append(footer);
    if (registerEntry) content.append(headingGroup, account);
  }

  if (cover && image) {
    image.classList.add("vd-cover-art");
    if (pictureSheet) {
      const panel = createElement("div", "vd-meiji-copy");
      panel.append(...Array.from(content.childNodes));
      content.append(image, panel);
    } else {
      content.prepend(image);
    }
  }
  article.append(content);
  return article;
}

/** Find the most specific recognized topic in a story's saved tags, as its tag and label. */
export function getStoryTopic(tags: readonly string[]): [string, string] | undefined {
  // Older issues used "foreign" for the international desk.
  return Object.entries(storyTopicLabels).find(([tag]) =>
    tags.includes(tag) || (tag === "international" && tags.includes("foreign")),
  );
}

/** Mark a headline or story footer with the most specific recognized topic in its saved tags. */
function renderStoryTopic(tags: readonly string[]): HTMLElement {
  const mark = createElement("span", "vd-story-topic");
  const [topic, label] = getStoryTopic(tags) ?? [];
  if (topic && label) {
    mark.dataset.topic = topic;
    mark.setAttribute("role", "img");
    mark.setAttribute("aria-label", label);
    mark.title = label;
  } else {
    mark.setAttribute("aria-hidden", "true");
  }
  return mark;
}

/** Build the observation turn for a heading or feed action row. */
function renderStoryTurn(turn: number, inline = false): HTMLElement {
  return createElement(inline ? "span" : "p", "vd-story-turn", `Turn ${turn}`);
}

/** Print the actual story date or, if it is unknown, identify the issue date. */
function renderDateline(item: IssueItem, issueTurn: number): HTMLElement {
  const line = createElement("p", "vd-story-dateline");
  const topic = getStoryTopic(item.tags)?.[1];
  if (topic) line.append(createElement("span", "vd-story-dateline-topic", `${topic},`), " ");
  const date = item.observedTurn === undefined ? `Issue turn ${issueTurn}` : `Turn ${item.observedTurn}`;
  line.append(createElement("span", "vd-story-turn", date));
  return line;
}

/** Build the feed avatar, using the headline initial when needed. */
function renderAvatar(item: IssueItem): HTMLElement {
  const avatar = createElement("div", `vd-avatar vd-avatar--${item.avatar?.tone ?? "slate"}`);
  avatar.setAttribute("aria-hidden", "true");
  avatar.textContent =
    item.avatar?.initials ?? inlineText(item.headline).trim().slice(0, 1).toUpperCase();
  return avatar;
}

/** Show the recurring category account and put a recorded or issue turn on every post. */
function renderFeedAccount(
  item: IssueItem,
  assetBaseUrl: string,
  { designId, publicationTitle, issueTurn }: NonNullable<StoryRenderContext["feedAccount"]>,
): HTMLElement {
  const topic = getStoryTopic(item.tags)?.[0];
  const [name, handle] = (topic && feedAccounts[topic]) || [publicationTitle, "agorafeed"];
  const avatar = createElement("img", "vd-avatar vd-account-avatar");
  avatar.alt = "";
  const url = resolveAssetUrl(assetBaseUrl, `${designId}.account-${topic ?? "publication"}`);
  if (url) avatar.src = url;
  const turn = renderStoryTurn(item.observedTurn ?? issueTurn, true);
  if (item.observedTurn === undefined) turn.title = "Issue turn; observation turn unavailable";
  const identity = createElement("p", "vd-feed-identity");
  identity.append(createElement("strong", undefined, name),
    createElement("span", "vd-feed-handle", `@${handle}`), turn);
  const header = createElement("header", "vd-feed-account");
  header.append(avatar, identity);
  return header;
}

/** Build the figure for an item image, or null when no image is registered. */
function renderStoryImage(item: IssueItem, assetBaseUrl: string): HTMLElement | null {
  if (!item.image) return null;
  const url = resolveAssetUrl(assetBaseUrl, item.image.assetId);
  if (!url) return null;
  const asset = getNewspaperAsset(item.image.assetId);
  const figure = createElement("figure", "vd-story-art");
  const image = createElement("img");
  image.src = url;
  image.alt = item.image.altText;
  if (asset?.width) image.width = asset.width;
  if (asset?.height) image.height = asset.height;
  figure.append(image);
  if (item.image.caption) figure.append(createElement("figcaption", undefined, item.image.caption));
  return figure;
}

/** Build the story footer with reversible votes, any earlier report, and the feed's turn. */
function renderStoryFooter(
  item: IssueItem,
  vote: VoteValue,
  designId: RendererFamily,
  assetBaseUrl: string,
  voteStyle?: string,
  hasFeedAccount = false,
): HTMLElement {
  const footer = createElement("footer", "vd-story-footer");
  const links = createElement("div", "vd-story-links");

  if (item.earlierReport) {
    const earlierReportLink = createElement("a", "vd-text-link", item.earlierReport.label);
    earlierReportLink.href = "#";
    bindReaderAction(earlierReportLink, {
      type: "follow-link",
      itemId: item.id,
      target: item.earlierReport.target,
    });
    links.append(earlierReportLink);
  }

  const votes = createElement("div", "vd-votes");
  votes.setAttribute("role", "group");
  votes.setAttribute("aria-label", `Coverage preference: ${inlineText(item.headline)}`);

  for (const value of ["up", "down"] as const) {
    const button = createElement("button", "vd-vote");
    button.type = "button";
    button.dataset.vdVoteItem = item.id;
    button.dataset.vdVoteValue = value;
    if (voteStyle) button.dataset.vdVoteStyle = voteStyle;
    button.setAttribute(
      "aria-label",
      `${value === "up" ? "More" : "Less"} coverage like: ${inlineText(item.headline)}`,
    );
    button.title = value === "up" ? "More like this" : "Less like this";
    const icon = createElement("img", "vd-vote-icon");
    icon.alt = "";
    icon.setAttribute("aria-hidden", "true");
    icon.width = 20;
    icon.height = 20;
    button.append(icon);
    votes.append(button);
  }

  footer.append(links);
  if (designId === "feed" && !hasFeedAccount) {
    const actions = createElement("div", "vd-feed-actions");
    if (item.observedTurn !== undefined) actions.append(renderStoryTurn(item.observedTurn, true));
    actions.append(votes);
    footer.append(actions);
  } else {
    footer.append(votes);
  }
  applyVoteState(footer, item.id, vote, designId, assetBaseUrl);
  return footer;
}

/** Read a single series of comparable percentages. Missing observations have no value. */
function evidenceShares(evidence: EvidenceTable): Array<number | null> | undefined {
  if (evidence.columns.length !== 2) return undefined;
  const shares: Array<number | null> = [];
  let observations = 0;
  for (const row of evidence.rows) {
    if (row.hasMissingValues) {
      shares.push(null);
      continue;
    }
    const value = row.values[0].trim();
    if (!/^\d+(?:\.\d+)?\s*%$/.test(value)) return undefined;
    const share = Number.parseFloat(value);
    if (share > 100) return undefined;
    shares.push(share);
    observations++;
  }
  return observations >= 2 ? shares : undefined;
}

/** Plot each percentage independently in table order, leaving an open ring for missing values. */
function renderEvidenceDots(shares: readonly (number | null)[]): SVGSVGElement {
  const namespace = "http://www.w3.org/2000/svg";
  const plot = document.createElementNS(namespace, "svg");
  plot.classList.add("vd-evidence-plot");
  plot.setAttribute("viewBox", "0 0 200 96");
  plot.setAttribute("aria-hidden", "true");
  plot.setAttribute("focusable", "false");
  const top = 8;
  const baseline = 84;
  const midpoint = (top + baseline) / 2;

  /** Add one ruled stroke to the plot. */
  function stroke(role: string, pathData: string): void {
    const path = document.createElementNS(namespace, "path");
    path.classList.add(`vd-plot-${role}`);
    path.setAttribute("d", pathData);
    plot.append(path);
  }

  stroke("guide", `M6 ${midpoint}Q103 ${midpoint - 1.5} 194 ${midpoint}`);
  stroke("axis", `M5 ${baseline}C60 ${baseline + 1.2} 130 ${baseline - 1} 195 ${baseline + .4}`);
  for (const [index, share] of shares.entries()) {
    const x = 16 + index * 168 / (shares.length - 1);
    const y = share === null ? baseline : baseline - share * (baseline - top) / 100;
    if (share === null) stroke("gap-stem", `M${x} ${baseline - 7}V${top + 4}`);
    else if (share > 0) stroke("stem", `M${x} ${baseline}V${y}`);
    const dot = document.createElementNS(namespace, "circle");
    dot.classList.add(share === null ? "vd-plot-gap" : "vd-plot-dot");
    dot.setAttribute("cx", String(x));
    dot.setAttribute("cy", String(y));
    dot.setAttribute("r", share === null ? "4.6" : "4.8");
    plot.append(dot);
  }
  return plot;
}

/** Render an evidence table with optional marks when the values share a percentage scale. */
export function renderEvidence(
  evidence: EvidenceTable, figure: HTMLElement | null = null, marks?: DesignRendering["evidenceMarks"],
): HTMLElement {
  const shares = marks ? evidenceShares(evidence) : undefined;
  const aside = createElement("aside", "vd-evidence");
  const table = createElement("table");
  const caption = createElement("caption");
  caption.append(createElement("strong", undefined, evidence.title));
  caption.append(createElement("span", "vd-evidence-description", evidence.description));
  table.append(caption);

  const head = createElement("thead");
  const headRow = createElement("tr");
  for (const column of evidence.columns) {
    const cell = createElement("th");
    cell.scope = "col";
    cell.textContent = column;
    headRow.append(cell);
  }
  head.append(headRow);
  table.append(head);

  const body = createElement("tbody");
  for (const [index, row] of evidence.rows.entries()) {
    const tableRow = createElement("tr");
    if (row.hasMissingValues) tableRow.className = "vd-missing";
    const label = createElement("th");
    label.scope = "row";
    label.textContent = row.label;
    tableRow.append(label);
    for (const value of row.values) {
      const cell = createElement("td");
      const share = shares?.[index];
      if (marks === "bars" && shares) {
        const reading = createElement("span", "vd-evidence-reading");
        const track = createElement("span", "vd-feed-meter");
        track.setAttribute("aria-hidden", "true");
        if (share != null) {
          const fill = createElement("span");
          fill.style.width = `${share}%`;
          track.append(fill);
        }
        reading.append(track, createElement("span", undefined, value));
        cell.append(reading);
      } else if (marks === "crates" && share != null) {
        const reading = createElement("span", "vd-evidence-reading");
        const symbols = createElement("span", "vd-evidence-symbols");
        symbols.setAttribute("aria-hidden", "true");
        for (let points = 0; points < share; points += 10) {
          const crate = createElement("span", "vd-evidence-crate");
          if (share - points < 10) crate.style.setProperty("--vd-crate-fill", `${(share - points) * 10}%`);
          symbols.append(crate);
        }
        reading.append(createElement("span", undefined, value), symbols);
        cell.append(reading);
      } else {
        cell.textContent = value;
      }
      tableRow.append(cell);
    }
    body.append(tableRow);
  }
  table.append(body);
  aside.append(table);

  if (shares && marks === "crates") {
    aside.append(createElement("p", "vd-evidence-key",
      "Each crate represents 10 percentage points. A partial crate shows the remainder."));
  }
  // Keep the table alone when the gutter cannot show distinct dots for every row.
  if (shares && marks === "dots" && shares.length <= 16) aside.append(renderEvidenceDots(shares));
  if (evidence.footnote) {
    aside.append(createElement("p", "vd-evidence-note", evidence.footnote));
  }
  if (figure) aside.append(figure);
  return aside;
}

/** Refresh the pressed state and icon on every vote button for one item. */
export function applyVoteState(
  container: HTMLElement,
  itemId: string,
  value: VoteValue,
  designId: RendererFamily,
  assetBaseUrl: string,
): void {
  for (const button of Array.from(
    container.querySelectorAll<HTMLButtonElement>("[data-vd-vote-item]"),
  )) {
    if (button.dataset.vdVoteItem !== itemId) continue;
    const direction = button.dataset.vdVoteValue;
    if (direction !== "up" && direction !== "down") continue;
    const selected = value === direction;
    button.setAttribute("aria-pressed", String(selected));
    const icon = button.querySelector<HTMLImageElement>("img");
    if (!icon) continue;
    const assetId = getNewspaperVoteIconPair(designId, direction, button.dataset.vdVoteStyle)[selected ? "selected" : "neutral"];
    const url = resolveAssetUrl(assetBaseUrl, assetId);
    if (url) icon.src = url;
  }
}
