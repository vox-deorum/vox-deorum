/**
 * Shared newspaper reader.
 *
 * mountReader is the only entry point used by the browser host and the export
 * bridge. It builds the publication from structured data, keeps one vote map
 * for all pages, and returns a readiness promise plus a disposal method.
 */
import type { IssueDocument } from "../../../src/newspaper/contracts/issue.js";
import type { ReaderAction, ReaderState, VoteValue } from "../../../src/newspaper/contracts/reader.js";
import type { RenderProfile } from "../../../src/newspaper/contracts/render.js";
import {
  computeRenderLayout,
  defaultRenderProfile,
  newspaperDesignDefaults,
} from "../../../src/newspaper/renderer/layout.js";
import { getNewspaperAsset, getStoryVoteStyle } from "../../../src/newspaper/renderer/assets.js";
import { getDesignRendering } from "../../../src/newspaper/renderer/design-rendering.js";
import { applyPublicationPresentation } from "./presentation.js";
import { renderStory, applyVoteState, getStoryTopic } from "./story.js";
import {
  parseIssueDocument,
  parseRenderProfile,
  validateRenderProfileForDesign,
} from "../../../src/newspaper/renderer/validation.js";
import { parseReaderState } from "../../../src/newspaper/contracts/reader.js";
import { inlineText } from "../../../src/newspaper/contracts/issue-text.js";
import {
  createReaderState,
  getVote,
  setActivePage,
  setPageScroll,
  toggleVote,
} from "../../../src/newspaper/renderer/state.js";
import { bindReaderAction, getReaderAction } from "./actions.js";
import { createElement, resolveAssetUrl } from "./dom.js";
import { waitForMedia } from "./measure.js";
import { mountCottonCords } from "./cotton-cords.js";
import { mountSerpentRunestone } from "./serpent-runestone.js";
import { mountStampedBarkCloth } from "./stamped-bark-cloth.js";
import { mountWinterCountHide } from "./winter-count-hide.js";
import { renderCableOffice } from "./telegram-form.js";
import { arrangeWeeklySpread, renderIndexContents } from "./press-layouts.js";
import { arrangeContactSheet } from "./darkroom-contact-sheet.js";
import { numberTeletextStory, renderTeletextDirectory, teletextPageNumber } from "./teletext-screen.js";
import { mountEpaperEdition } from "./epaper-edition.js";
import { arrangePhotoMonthly } from "./newsstand-photo-monthly.js";
import { dressStoryCards } from "./story-card-stack.js";
import { mountSteppedOpener } from "./stepped-opener.js";
import { chooseScenes } from "./embroidered-frieze.js";
import "./reader.css";

/** Options used by the browser reader and the fixed export bridge. */
export interface ReaderMountOptions {
  mode?: "reader" | "export";
  profile?: RenderProfile;
  assetBaseUrl?: string;
}

/** Handle returned to a host that mounts a publication. */
export interface ReaderHandle {
  ready: Promise<void>;
  dispose(): void;
  getState(): ReaderState;
  getActivePageId(): string;
  selectPage(pageId: string): void;
  /** Reveal a report and focus its headline. Return false for an unknown item. */
  focusArticle(itemId: string): boolean;
  /** Reconcile saved votes without rebuilding the paper or changing its reading position. */
  replaceVotes(votes: Record<string, VoteValue>): void;
}

let instanceCounter = 0;

/** Return a unique prefix for element ids inside one reader instance. */
function nextInstancePrefix(): string {
  instanceCounter += 1;
  return `vd-reader-${instanceCounter}`;
}

/** Build a reader profile from the space available inside its host. */
function defaultProfile(root: HTMLElement, designId: keyof typeof newspaperDesignDefaults): RenderProfile {
  const style = getComputedStyle(root);
  const availableWidth = root.getBoundingClientRect().width - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
    - parseFloat(style.borderLeftWidth) - parseFloat(style.borderRightWidth);
  return {
    ...defaultRenderProfile,
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    paperWidth: Math.min(defaultRenderProfile.paperWidth, availableWidth > 0 ? availableWidth : window.innerWidth),
    scrollbarGutter: newspaperDesignDefaults[designId].scrollbarGutter,
  };
}

/** Mount an issue into a root element and return its ready and disposal handle. */
export function mountReader(
  root: HTMLElement,
  issueInput: unknown,
  stateInput: unknown,
  onAction: (action: ReaderAction) => void,
  options: ReaderMountOptions = {},
): ReaderHandle {
  const issue = parseIssueDocument(issueInput);
  const designId = issue.publication.presentation.rendererFamily;
  const rendering = getDesignRendering(issue.publication.designId);
  const glossyPhotoWeekly = issue.publication.designId === "glossy-photo-weekly";
  const asymmetricGrid = issue.publication.designId === "asymmetric-grid";
  const cutAndPasteZine = issue.publication.designId === "cut-and-paste-zine";
  const teletext = issue.publication.designId === "teletext-screen";
  const missionConsole = issue.publication.designId === "mission-console";
  const reportPages = rendering.reportPages;
  const feedAccount = rendering.accountTimeline
    ? { designId: issue.publication.designId, publicationTitle: issue.publication.title, issueTurn: issue.cutoff.turn }
    : undefined;
  const mode = options.mode ?? "reader";
  root.classList.add("vd-newspaper");
  const profile = options.profile ? parseRenderProfile(options.profile) : defaultProfile(root, designId);
  validateRenderProfileForDesign(profile, designId, mode === "export");

  let layout = computeRenderLayout(designId, profile);
  const assetBaseUrl = options.assetBaseUrl ?? document.baseURI;
  const instancePrefix = nextInstancePrefix();
  const itemById = new Map(issue.items.map((item) => [item.id, item]));
  const pageElements = new Map<string, HTMLElement>();
  const tabElements = new Map<string, HTMLButtonElement>();

  let state = createReaderState(issue, parseReaderState(stateInput));
  let disposed = false;

  const viewport = mode === "reader" ? createElement("div", "vd-reader-viewport") : null;
  const publication = createElement("div", "vd-publication");
  const header = createElement("header", "vd-header");
  header.dataset.vdRegion = "header";
  const frontPage = issue.pages[0];
  const banner = rendering.frontPageBanner
    ? createElement("div", "vd-front-banner")
    : undefined;
  if (banner && frontPage) {
    header.dataset.frontLayout = frontPage.layout;
    if (frontPage.layout === "ordinary") {
      // The first story is already a poster below, so announce the last one above the nameplate.
      const item = itemById.get(frontPage.itemIds.at(-1) ?? "");
      if (item) banner.append(createElement("p", "vd-banner-headline", inlineText(item.headline)));
    }
    header.append(banner);
  }
  if ((teletext || missionConsole) && frontPage) header.dataset.frontLayout = frontPage.layout;

  const masthead = createElement("div", "vd-masthead");
  const title = createElement("h1", "vd-title", issue.publication.title);
  const nameplate = rendering.mastheadNameplate;
  const printedNameplate = nameplate?.title === issue.publication.title ? nameplate : undefined;
  if (teletext && issue.publication.title === "Teletext Bulletin") {
    title.classList.add("vd-teletext-nameplate");
    title.setAttribute("aria-label", issue.publication.title);
    const service = createElement("span", "vd-teletext-service", "TELE\nTEXT");
    service.setAttribute("aria-hidden", "true");
    title.replaceChildren(service);
  }
  if (glossyPhotoWeekly && issue.publication.title === "The National Pictorial") {
    title.classList.add("vd-weekly-nameplate");
    title.replaceChildren(
      createElement("span", "vd-weekly-prefix", "The National "),
      createElement("span", "vd-weekly-word", "Pictorial"),
    );
  }
  const pictogramBulletin = issue.publication.designId === "pictogram-bulletin";
  if (pictogramBulletin) {
    if (issue.publication.title === "The Visual Method")
      title.classList.add("vd-visual-nameplate");
    if (issue.publication.title === "The Vienna Method")
      title.classList.add("vd-vienna-nameplate");
  }
  // The stock zine title shows its marker lettering; the live h1 text stays for assistive technology.
  if (cutAndPasteZine && issue.publication.title === "The Paste-Up")
    title.classList.add("vd-zine-nameplate");
  const sundayFunnies = issue.publication.designId === "sunday-funnies";
  if (sundayFunnies) {
    const imprint = createElement("div", "vd-comic-imprint");
    imprint.append(
      createElement("span", undefined, "The Comic Section"),
      createElement("span", undefined, issue.cutoff.label),
      createElement("span", undefined, "In Four Colours"),
    );
    header.append(imprint);
    if (issue.publication.title === "The Sunday Colour") masthead.classList.add("vd-comic-nameplate");
  }
  if (issue.publication.designId === "evening-extra") {
    const extraName = /^The (Evening|Park Row) Extra$/.exec(issue.publication.title)?.[1];
    if (extraName) title.replaceChildren("The ", createElement("span", "vd-extra-ribbon", extraName), " Extra");
  }
  masthead.append(title);
  if (reportPages) {
    const status = createElement("div", "vd-epaper-status");
    status.append(createElement("span", undefined, issue.cutoff.label));
    if (issue.publication.editionNumber !== undefined)
      status.append(createElement("span", undefined, `No. ${issue.publication.editionNumber}`));
    masthead.prepend(status);
  }
  if (pictogramBulletin) {
    const imprint = createElement("span", "vd-vienna-imprint", "Werkstatt für Bildstatistik");
    imprint.lang = "de";
    masthead.append(imprint);
  }

  let mastheadLegend: HTMLElement | undefined;
  const legendInRegister = rendering.mastheadDate === "register" &&
    rendering.mastheadLegend?.placement !== "masthead";
  if (rendering.mastheadLegend) {
    const { label, language, gloss } = rendering.mastheadLegend;
    mastheadLegend = createElement("div", "vd-masthead-legend");
    mastheadLegend.title = gloss;
    const lettering = createElement("span", undefined, label);
    lettering.lang = language;
    lettering.dir = "auto";
    mastheadLegend.append(lettering, createElement("small", undefined, gloss));
    if (!legendInRegister) masthead.append(mastheadLegend);
  }

  const ornament = createOrnamentImage(issue, assetBaseUrl);
  if (ornament && nameplate) {
    if (printedNameplate) {
      title.lang = printedNameplate.language;
      ornament.setAttribute("alt", printedNameplate.lettering ?? issue.publication.title);
      ornament.removeAttribute("aria-hidden");
      title.replaceChildren(ornament);
    }
  } else if (ornament) {
    const position = rendering.titleOrnamentBefore === undefined
      ? -1 : issue.publication.title.indexOf(rendering.titleOrnamentBefore);
    if (position > 0) {
      ornament.classList.add("vd-title-ornament");
      title.replaceChildren(
        createElement("span", "vd-title-prefix", issue.publication.title.slice(0, position).trimEnd()),
        " ", ornament, " ",
        createElement("span", "vd-title-suffix", issue.publication.title.slice(position)),
      );
    } else {
      masthead.append(ornament);
    }
  }
  if (rendering.mastheadDate === "title") {
    const date = createElement("span", "vd-title-date");
    date.append(createElement("i", "vd-title-for", "for "), issue.cutoff.label);
    title.append(" ", date);
  }
  if (rendering.mastheadImprint === "issue") {
    masthead.append(createElement("span", "vd-cable-turn", `Issue ${issue.cutoff.label}`));
  }
  if (rendering.mastheadImprint === "edition" && !reportPages) {
    const imprint = createElement("div", "vd-coffeehouse-imprint");
    if (issue.publication.editionNumber !== undefined) {
      if (rendering.localizedEdition) {
        const { label, language } = rendering.localizedEdition;
        const number = new Intl.NumberFormat(language, { useGrouping: false }).format(issue.publication.editionNumber);
        const localized = createElement("span", "vd-localized-edition", `${label} ${number}`);
        localized.lang = language;
        localized.dir = "auto";
        imprint.append(localized);
      }
      imprint.append(createElement("span", undefined, `No. ${issue.publication.editionNumber}`));
    }
    if (!rendering.mastheadDate) imprint.append(createElement("span", undefined, issue.cutoff.label));
    if (imprint.hasChildNodes()) masthead.append(imprint);
  }
  const returnsImprint = rendering.mastheadImprint === "returns";
  if (returnsImprint) {
    const imprint = createElement("div", "vd-returns-imprint");
    imprint.append(createElement("p", "vd-returns-label", "Close of Returns"));
    if (frontPage?.layout === "breaking")
      imprint.append(createElement("p", "vd-returns-extra", "Special edition"));
    const cutoff = createElement("p", "vd-returns-cutoff");
    cutoff.append("Turn ", createElement("strong", undefined, String(issue.cutoff.turn)));
    imprint.append(cutoff, createElement("p", "vd-returns-place", issue.receiver.label));
    masthead.append(imprint);
  }

  const tabs = createElement("nav", "vd-tabs");
  tabs.setAttribute("role", "tablist");
  tabs.setAttribute("aria-label", "News sections");

  for (const [pageIndex, page] of issue.pages.entries()) {
    const tab = createElement("button", "vd-tab", page.label);
    if (teletext) {
      tab.prepend(createElement("span", "vd-teletext-page-number", `${teletextPageNumber(pageIndex)} `));
    }
    if (returnsImprint) {
      const dots = createElement("span", "vd-contents-dots");
      const number = createElement("span", "vd-contents-number", String(pageIndex + 1));
      dots.setAttribute("aria-hidden", "true");
      number.setAttribute("aria-hidden", "true");
      tab.append(dots, number);
    }
    tab.type = "button";
    tab.id = `${instancePrefix}-tab-${page.id}`;
    tab.dataset.vdPageId = page.id;
    tab.setAttribute("role", "tab");
    tab.setAttribute("aria-controls", `${instancePrefix}-page-${page.id}`);
    bindReaderAction(tab, {
      type: "select-page",
      pageId: page.id,
      previousPageId: null,
    });
    tabs.append(tab);
    tabElements.set(page.id, tab);
  }

  header.append(masthead);
  if (glossyPhotoWeekly) {
    const register = createElement("div", "vd-weekly-register");
    register.append(createElement("span", "vd-weekly-turn", issue.cutoff.label), tabs);
    header.append(register);
  } else if (returnsImprint) {
    const contents = createElement("div", "vd-returns-contents");
    contents.append(createElement("p", "vd-returns-label", "Contents"), tabs);
    masthead.prepend(contents);
  } else if (rendering.mastheadDate === "register") {
    const register = createElement("div", "vd-issue-register");
    const date = createElement("p", "vd-issue-date", issue.cutoff.label);
    if (legendInRegister && mastheadLegend) register.append(mastheadLegend);
    register.append(tabs, date);
    if (printedNameplate) {
      if (printedNameplate.runningTitle)
        register.append(createElement("span", "vd-nameplate-running-title", printedNameplate.runningTitle));
      if (printedNameplate.gloss)
        register.append(createElement("span", "vd-nameplate-gloss", printedNameplate.gloss));
    }
    header.append(register);
  } else {
    header.append(tabs);
  }
  if (missionConsole) {
    const handle = createElement("span", "vd-console-handle");
    handle.setAttribute("aria-hidden", "true");
    const caution = createElement("span", "vd-console-lamp", "Caution");
    if (frontPage?.layout !== "breaking") caution.setAttribute("aria-hidden", "true");
    const counter = createElement("div", "vd-console-counter");
    const digits = createElement("span", "vd-console-drums");
    for (const digit of String(issue.cutoff.turn)) digits.append(createElement("span", undefined, digit));
    digits.setAttribute("aria-hidden", "true");
    const turn = createElement("span", "vd-console-turn", "Turn");
    counter.setAttribute("role", "img");
    counter.setAttribute("aria-label", issue.cutoff.label);
    turn.setAttribute("aria-hidden", "true");
    counter.append(turn, digits);
    header.append(handle, caution, counter);
  }
  const teletextStatus = teletext ? createElement("span", "vd-teletext-status", "P100") : undefined;
  if (teletextStatus) masthead.prepend(teletextStatus);
  if (rendering.dispatchFields) header.append(renderCableOffice(issue));
  publication.append(header);

  const pages = createElement("div", "vd-pages");
  const boundPalmLeaves = rendering.storyGrouping === "leaves";
  const filmStrips = rendering.storyGrouping === "film-strips";
  for (const [pageIndex, page] of issue.pages.entries()) {
    const section = createElement("section", "vd-page");
    section.id = `${instancePrefix}-page-${page.id}`;
    section.dataset.vdRegion = "page";
    section.dataset.vdPageId = page.id;
    section.dataset.layout = page.layout;
    section.setAttribute("role", "tabpanel");
    section.setAttribute("aria-labelledby", `${instancePrefix}-tab-${page.id}`);
    section.tabIndex = 0;

    const content = createElement("div", "vd-page-content");
    const storyList = createElement("div", "vd-storylist");
    storyList.dataset.layout = page.layout;

    let itemIds = page.itemIds;
    if (rendering.storyOrder === "observed-turn") {
      // Almanack pages read by observation date. Keep a designated lead first when the page has one.
      const undated = issue.cutoff.turn + 1;
      const byDate = (a: string, b: string) =>
        (itemById.get(a)?.observedTurn ?? undated) - (itemById.get(b)?.observedTurn ?? undated);
      itemIds = page.hasLead
        ? [page.itemIds[0], ...page.itemIds.slice(1).sort(byDate)]
        : [...page.itemIds].sort(byDate);
    }
    const lead = page.hasLead ? itemIds[0] : undefined;
    // The ordinary Asymmetric Grid front flows down each stack before crossing the gutter.
    const splitAsymmetricFront = rendering.frontStacks === true
      && page === issue.pages[0] && page.layout === "ordinary" && itemIds.length > 1;
    const leftStack = splitAsymmetricFront ? createElement("div", "vd-index-stack") : storyList;
    const rightStack = splitAsymmetricFront ? createElement("div", "vd-index-stack") : storyList;
    if (splitAsymmetricFront) storyList.append(leftStack, rightStack);
    const leftCount = Math.floor(itemIds.length / 2);
    let leaf: HTMLElement | undefined;
    const scenes = rendering.storyScenes
      ? chooseScenes(itemIds.map(itemId => getStoryTopic(itemById.get(itemId)?.tags ?? [])?.[0]))
      : undefined;
    itemIds.forEach((itemId, index) => {
      const item = itemById.get(itemId);
      if (!item) return;
      const isLead = itemId === lead;
      const story = renderStory(item, page, isLead, {
        instancePrefix,
        designId,
        rendering,
        issueTurn: issue.cutoff.turn,
        assetBaseUrl,
        vote: getVote(state, item.id),
        voteStyle: getStoryVoteStyle(issue.publication.designId, index),
        messageNumber: rendering.dispatchFields ? index + 1 : undefined,
        panelNumber: sundayFunnies ? index + 1 : undefined,
        indexNumber: asymmetricGrid ? index + 1 : undefined,
        feedAccount,
      });
      if (scenes) story.dataset.scene = scenes[index];
      if (teletext) numberTeletextStory(story, teletextPageNumber(pageIndex) + index + 1);
      if (banner && page === frontPage && page.layout === "breaking" && isLead) {
        // Keep the live headline and deck links on the printed banner.
        for (const element of story.querySelectorAll(":scope > .vd-story-content > :is(.vd-headline, .vd-deck)")) {
          banner.append(element);
        }
      }
      if (!boundPalmLeaves) {
        (index < leftCount ? leftStack : rightStack).append(story);
      } else if (leaf && !isLead) {
        leaf.append(story);
        leaf = undefined;
      } else {
        // The lead gets its own leaf. On a brief leaf the stitch sits between the two stories.
        const newLeaf = createElement("div", isLead ? "vd-palm-leaf vd-palm-leaf--lead" : "vd-palm-leaf");
        newLeaf.append(story);
        storyList.append(newLeaf);
        if (!isLead) {
          const stitch = createElement("div", "vd-palm-stitch");
          stitch.setAttribute("aria-hidden", "true");
          newLeaf.append(stitch);
          leaf = newLeaf;
        }
      }
    });

    if (sundayFunnies) {
      const strip = createElement("div", "vd-comic-strip");
      strip.setAttribute("aria-hidden", "true");
      for (let panel = 0; panel < 3; panel++) strip.append(createElement("span"));
      content.append(strip);
    }
    if (glossyPhotoWeekly && pageIndex === 0 && page.layout === "ordinary") arrangeWeeklySpread(storyList);
    if (filmStrips) arrangeContactSheet(storyList);
    if (rendering.storyGrouping === "cover") {
      arrangePhotoMonthly(storyList, issue.publication.editionNumber ?? issue.cutoff.turn, pageIndex,
        mode === "export" ? issue.issueId : undefined);
    }
    if (asymmetricGrid && pageIndex === 0 && itemIds.length > 1) {
      content.append(renderIndexContents(storyList, issue.publication.editionNumber ?? issue.cutoff.turn));
    }
    if (teletext && page.layout !== "analysis" && itemIds.length > 1) {
      const stories = Array.from(storyList.children);
      const exportIssueId = mode === "export" ? issue.issueId : undefined;
      if (page.layout === "breaking" && page.hasLead && stories[0]) {
        const leadRow = createElement("div", "vd-teletext-lead-row");
        leadRow.append(stories[0], renderTeletextDirectory(stories.slice(1), exportIssueId));
        storyList.prepend(leadRow);
      } else if (page.layout === "ordinary") {
        content.append(renderTeletextDirectory(stories, exportIssueId));
      }
    }
    content.append(storyList);
    if (issue.publication.motto)
      content.append(createElement("p", "vd-motto", issue.publication.motto));
    if (glossyPhotoWeekly || asymmetricGrid) {
      const folio = createElement("footer", "vd-issue-folio", String(pageIndex + 1));
      folio.setAttribute("aria-label", `Page ${pageIndex + 1}`);
      content.append(folio);
    } else if (!filmStrips && !reportPages) {
      content.append(renderEndRule(issue, assetBaseUrl));
    }
    const nextPage = rendering.sectionCatchword && issue.pages[pageIndex + 1];
    if (nextPage) {
      const catchword = createElement("button", "vd-section-catchword", nextPage.label);
      catchword.type = "button";
      catchword.setAttribute("aria-label", `Next section: ${nextPage.label}`);
      bindReaderAction(catchword, { type: "select-page", pageId: nextPage.id, previousPageId: page.id });
      content.append(catchword);
    }
    section.append(content);
    section.hidden = page.id !== state.activePageId;

    pages.append(section);
    pageElements.set(page.id, section);
  }

  publication.append(pages);
  if (rendering.storyCards) dressStoryCards(issue, pageElements, tabElements, assetBaseUrl);
  const edition = reportPages
    ? mountEpaperEdition(issue, publication, pageElements, itemById, selectPage, viewport)
    : undefined;
  edition?.sectionChanged(state.activePageId);
  if (viewport) viewport.append(publication);
  const mounted = viewport ?? publication;
  root.replaceChildren(mounted);
  root.classList.add("vd-newspaper");
  root.dataset.design = designId;
  root.dataset.publicationDesign = issue.publication.designId;
  root.dataset.mode = mode;
  root.dataset.issueId = issue.issueId;
  const presentation = applyPublicationPresentation(root, issue.publication, assetBaseUrl, instancePrefix);
  applyLayout();
  const splitExport = mode === "export" && !root.hasAttribute("data-preview-screenshot");
  const overlay = rendering.steppedOpener ? mountSteppedOpener(publication) : mountOverlay();

  /** Mount the artwork that follows the visible page as it reflows. */
  function mountOverlay() {
    switch (rendering.overlay) {
      case "cotton-cords": return mountCottonCords(publication, instancePrefix);
      case "serpent-stone": return mountSerpentRunestone(publication, instancePrefix, !splitExport);
      case "tanned-hide": return mountWinterCountHide(publication, instancePrefix, splitExport);
      case "bark-cloth": return mountStampedBarkCloth(publication, instancePrefix);
    }
    return undefined;
  }

  /** Apply the shared layout metrics without rebuilding reader state or stories. */
  function applyLayout(): void {
    root.style.setProperty("--vd-content-width", `${layout.contentWidth}px`);
    root.style.setProperty("--vd-paper-padding", `${layout.paperPadding}px`);
    root.style.setProperty("--vd-scrollbar-gutter", `${layout.scrollbarGutter}px`);
    root.style.setProperty("--vd-region-width", `${layout.regionWidth}px`);
    root.style.setProperty("--vd-text-scale", String(layout.textScale));
  }

  /** Reflow an automatically sized reader when its container or viewport changes. */
  function resizeReader(): void {
    if (disposed || options.profile || mode === "export") return;
    layout = computeRenderLayout(designId, defaultProfile(root, designId));
    applyLayout();
  }

  const observer = !options.profile && mode === "reader" ? new ResizeObserver(resizeReader) : null;
  observer?.observe(root);
  if (observer) window.addEventListener("resize", resizeReader);

  updatePageVisibility();

  /** Change the visible page and restore that page's scroll position. */
  function selectPage(pageId: string, announce: boolean): void {
    if (disposed || !pageElements.has(pageId)) return;
    const previousPageId = state.activePageId;
    if (previousPageId === pageId) return;

    if (viewport) state = setPageScroll(state, previousPageId, viewport.scrollTop);
    state = setActivePage(state, pageId);
    updatePageVisibility();
    if (viewport) viewport.scrollTop = state.scrollByPage[pageId] ?? 0;

    if (announce) {
      onAction({ type: "select-page", pageId, previousPageId });
    }
  }

  /** Show only the active page and keep every tab metric stable. */
  function updatePageVisibility(): void {
    for (const [pageId, element] of pageElements) {
      element.hidden = pageId !== state.activePageId;
    }
    for (const [pageId, tab] of tabElements) {
      const selected = pageId === state.activePageId;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
    }
    if (teletextStatus && mode === "reader") {
      const activeIndex = issue.pages.findIndex(page => page.id === state.activePageId);
      teletextStatus.textContent = `P${teletextPageNumber(activeIndex)}`;
    }
    overlay?.redraw();
  }

  /** Toggle a vote and refresh every copy of the item on every page. */
  function handleVote(button: HTMLElement): void {
    const itemId = button.dataset.vdVoteItem;
    const value = button.dataset.vdVoteValue;
    if (!itemId || (value !== "up" && value !== "down")) return;

    const previousValue = getVote(state, itemId);
    state = toggleVote(state, itemId, value);
    const nextValue = getVote(state, itemId);
    applyVoteState(root, itemId, nextValue, designId, assetBaseUrl);
    onAction({ type: "vote", itemId, value: nextValue, previousValue });
  }

  /** Route a click to a vote, a tab, or a typed link. */
  function handleClick(event: MouseEvent): void {
    if (disposed || !(event.target instanceof Element)) return;

    const voteButton = event.target.closest<HTMLElement>("[data-vd-vote-item]");
    if (voteButton && root.contains(voteButton)) {
      event.preventDefault();
      handleVote(voteButton);
      return;
    }

    const actionElement = event.target.closest<HTMLElement>("[data-vd-action-id]");
    if (!actionElement || !root.contains(actionElement)) return;
    const action = getReaderAction(actionElement);
    if (!action) return;
    event.preventDefault();

    if (action.type === "select-page") {
      selectPage(action.pageId, true);
      edition?.sectionChanged(action.pageId);
      if (edition && viewport) viewport.scrollTop = 0;
      return;
    }
    onAction(action);
  }

  /** Let arrow, Home, and End keys move between tabs with one tab stop. */
  function handleTabKeydown(event: KeyboardEvent): void {
    const tabList = Array.from(tabElements.values());
    const currentIndex = tabList.indexOf(document.activeElement as HTMLButtonElement);
    if (currentIndex < 0) return;

    let nextIndex: number | undefined;
    if (event.key === "ArrowRight") nextIndex = (currentIndex + 1) % tabList.length;
    if (event.key === "ArrowLeft") nextIndex = (currentIndex - 1 + tabList.length) % tabList.length;
    if (event.key === "Home") nextIndex = 0;
    if (event.key === "End") nextIndex = tabList.length - 1;
    if (nextIndex === undefined) return;

    event.preventDefault();
    const nextTab = tabList[nextIndex];
    const pageId = nextTab.dataset.vdPageId;
    if (!pageId) return;
    selectPage(pageId, true);
    edition?.sectionChanged(pageId);
    if (edition && viewport) viewport.scrollTop = 0;
    nextTab.focus({ preventScroll: true });
  }

  root.addEventListener("click", handleClick);
  tabs.addEventListener("keydown", handleTabKeydown);

  const ready = presentation.ready.then(() => waitForMedia(publication)).then(() => {
    if (!disposed) overlay?.redraw();
    if (!disposed && viewport?.scrollTop === 0) {
      viewport.scrollTop = state.scrollByPage[state.activePageId] ?? 0;
    }
  });

  return {
    ready,
    dispose(): void {
      if (disposed) return;
      disposed = true;
      observer?.disconnect();
      overlay?.dispose();
      window.removeEventListener("resize", resizeReader);
      root.removeEventListener("click", handleClick);
      tabs.removeEventListener("keydown", handleTabKeydown);
      if (mounted.parentElement !== root) return;
      presentation.dispose();
      root.replaceChildren();
      root.classList.remove("vd-newspaper");
      delete root.dataset.design;
      delete root.dataset.publicationDesign;
      delete root.dataset.mode;
      delete root.dataset.issueId;
      for (const property of [
        "--vd-content-width",
        "--vd-paper-padding",
        "--vd-scrollbar-gutter",
        "--vd-region-width",
        "--vd-text-scale",
      ]) {
        root.style.removeProperty(property);
      }
    },
    getState(): ReaderState {
      const current = viewport ? setPageScroll(state, state.activePageId, viewport.scrollTop) : state;
      return {
        activePageId: current.activePageId,
        scrollByPage: { ...current.scrollByPage },
        votes: { ...current.votes },
      };
    },
    getActivePageId(): string {
      return state.activePageId;
    },
    selectPage(pageId: string): void {
      if (!pageElements.has(pageId)) return;
      selectPage(pageId, false);
      edition?.sectionChanged(pageId);
    },
    /** Open the right section and focus its live headline. */
    focusArticle(itemId: string): boolean {
      if (edition) return edition.focusArticle(itemId);
      const page = issue.pages.find(candidate => candidate.itemIds.includes(itemId));
      if (!page) return false;
      selectPage(page.id, false);
      const headline = pageElements.get(page.id)?.querySelector<HTMLElement>(
        `[data-item-id="${CSS.escape(itemId)}"] .vd-headline`,
      );
      if (!headline) return false;
      headline.tabIndex = -1;
      headline.focus();
      return true;
    },
    replaceVotes(votes): void {
      const next = createReaderState(issue, { ...state, votes });
      for (const itemId of itemById.keys()) {
        const value = getVote(next, itemId);
        if (value !== getVote(state, itemId)) applyVoteState(root, itemId, value, designId, assetBaseUrl);
      }
      state = next;
    },
  };
}

/** Create the publication ornament, hidden from assistive technology. */
function createOrnamentImage(issue: IssueDocument, assetBaseUrl: string): HTMLElement | null {
  const assetId = issue.publication.presentation.assets?.ornamentAssetId;
  if (!assetId) return null;
  const url = resolveAssetUrl(assetBaseUrl, assetId);
  if (!url) return null;
  const asset = getNewspaperAsset(assetId);
  const image = createElement("img", "vd-ornament");
  image.src = url;
  image.alt = "";
  image.setAttribute("aria-hidden", "true");
  if (asset?.width) image.width = asset.width;
  if (asset?.height) image.height = asset.height;
  return image;
}

/** Create the closing rule, using the publication ornament when one exists. */
function renderEndRule(issue: IssueDocument, assetBaseUrl: string): HTMLElement {
  const rule = createElement("div", "vd-end-rule");
  rule.setAttribute("aria-hidden", "true");
  const ornament = createOrnamentImage(issue, assetBaseUrl);
  if (ornament) {
    ornament.classList.remove("vd-ornament");
    ornament.classList.add("vd-end-ornament");
    rule.append(ornament);
  }
  return rule;
}
