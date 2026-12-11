const MARKDOWN_LINK = /\[([^\]\n]+)\]\(<?(https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+)>?\)/gi;
const BARE_CITATION = /[ \t]*\(\[([^\]\n]+)\]\(<?(https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+)>?\)\)/gi;

const LIST_CITATION = /^([ \t]*(?:[-*+]|\d+[.)])[ \t]+)\*\*([^*\[\]\n]+)\*\*([ \t]*(?:[—–:-])[ \t]*[^\n]*?)[ \t]+\(\[[^\]\n]+\]\(<?(https?:\/\/(?:[^\s<>()]+|\([^\s<>()]*\))+)>?\)\)([.!?]?)[ \t]*$/gim;

function linkListItemTitles(text) {
  return text.replace(LIST_CITATION, (match, marker, title, body, url, punctuation) => {
    if (!URL.canParse(url) || body.includes("](")) {
      return match;
    }
    const destination = url.replace(/\(/g, "%28").replace(/\)/g, "%29");
    return `${marker}**[${title}](${destination})**${body}${punctuation}`;
  });
}

function pageKey(destination) {
  const url = new URL(destination);
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key)) {
      url.searchParams.delete(key);
    }
  }
  return url.href;
}

function linkTitle(title, destination) {
  const url = new URL(destination);
  const slug = url.pathname.split("/").filter(Boolean).at(-1);
  return (title?.trim() || slug?.replace(/[-_]+/g, " ") || url.hostname)
    .replace(/[[\]\\]/g, "\\$&")
    .replace(/\s+/g, " ");
}

export function formatCitations(parts) {
  const citedPages = new Map();
  const linkedPages = new Set();

  for (const part of parts) {
    for (const { type, title, url } of part.annotations ?? []) {
      if (type !== "url_citation" || !/^https?:\/\/[^\s<>]+$/i.test(url) || !URL.canParse(url)) {
        continue;
      }
      const key = pageKey(url);
      if (!citedPages.has(key)) {
        citedPages.set(key, { title, url });
      }
    }
  }

  const text = parts.map((part) => linkListItemTitles(part.text).replace(BARE_CITATION, (match, label, url) => {
    if (!URL.canParse(url) || label.toLowerCase().replace(/^www\./, "") !== new URL(url).hostname.replace(/^www\./, "")) {
      return match;
    }
    const key = pageKey(url);
    if (!citedPages.has(key)) {
      citedPages.set(key, { url });
    }
    return "";
  }).replace(MARKDOWN_LINK, (match, label, url) => {
    if (!URL.canParse(url)) {
      return match;
    }
    const key = pageKey(url);
    if (linkedPages.has(key)) {
      return label;
    }
    linkedPages.add(key);
    return match;
  })).join("\n").trim();

  const sources = [...citedPages].filter(([key]) => !linkedPages.has(key))
    .map(([, { title, url }]) => {
      const destination = url.replace(/\(/g, "%28").replace(/\)/g, "%29");
      return `- [${linkTitle(title, url)}](${destination})`;
    });
  return sources.length ? `${text}\n\n**Sources**\n${sources.join("\n")}` : text;
}
