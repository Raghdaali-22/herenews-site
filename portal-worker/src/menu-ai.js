// Reads menu text from uploaded photos or PDFs, and translates menu text into
// Arabic so Arabic searches find it. Uses the Claude API.
import Anthropic from "@anthropic-ai/sdk";
import { HttpError } from "./util.js";

const MODEL = "claude-opus-5-6";

function client(env) {
  if (!env.ANTHROPIC_API_KEY) throw new HttpError(503, "Menu reading isn't switched on yet.");
  const opts = { apiKey: env.ANTHROPIC_API_KEY };
  if (env.ANTHROPIC_BASE_URL) opts.baseURL = env.ANTHROPIC_BASE_URL;
  return new Anthropic(opts);
}

const ITEM = {
  type: "object",
  properties: {
    name: { type: "string" },
    name_ar: { type: "string" },
    price: { type: "string" },
    description: { type: "string" },
  },
  required: ["name", "name_ar", "price", "description"],
  additionalProperties: false,
};

const MENU_SCHEMA = {
  type: "object",
  properties: {
    is_menu: { type: "boolean" },
    sections: {
      type: "array",
      items: {
        type: "object",
        properties: {
          section: { type: "string" },
          section_ar: { type: "string" },
          items: { type: "array", items: ITEM },
        },
        required: ["section", "section_ar", "items"],
        additionalProperties: false,
      },
    },
  },
  required: ["is_menu", "sections"],
  additionalProperties: false,
};

const READ_PROMPT = `This is a restaurant or shop menu uploaded by the business that owns it, for its listing on a local news site.

Transcribe every dish or product exactly as printed, grouped by the menu's own sections, in reading order. For each item give:
- name: as printed, in English. If the menu is printed only in another language, give an English translation.
- name_ar: the item's name in Arabic. If the menu prints an Arabic name, copy it; otherwise translate (for well-known dishes use the usual Arabic name, e.g. "Chicken shawarma" -> "شاورما دجاج").
- price: as printed, including the currency sign, or "" if none.
- description: as printed, or "".
Give section and section_ar the same way, or "" if the menu has no sections. Don't invent items, prices or descriptions that aren't printed. If the image isn't a menu or price list, set is_menu to false and return no sections.`;

const OFFERS_PROMPT = `This is a flyer, weekly ad, coupon book or offer sheet uploaded by the business that owns it, for its listing on a local news site.

Transcribe every offer exactly as printed, grouped by the flyer's own sections or pages, in reading order. For each offer give:
- name: the product or deal as printed, in English. If it is printed only in another language, give an English translation.
- name_ar: the same name in Arabic, so Arabic speakers can find it in search.
- price: the sale price or discount exactly as printed (e.g. "$2.99/lb", "2 for $5", "Buy 1 get 1 free", "20% off"), or "" if none is printed.
- description: size, conditions, coupon code and dates the offer is valid, as printed, or "".
Give section and section_ar the same way (e.g. "Produce", "This week's deals"), or "" if there are no sections. Don't invent offers, prices or dates that aren't printed. If the image has no offers or prices, set is_menu to false and return no sections.`;

async function ask(env, content, schema) {
  const res = await client(env).beta.messages.create({
    model: MODEL,
    max_tokens: 32000,
    betas: ["server-side-fallback-2026-07-01"],
    fallbacks: "default",
    output_config: { effort: "medium", format: { type: "json_schema", schema } },
    messages: [{ role: "user", content }],
  }, { timeout: 120000 });
  if (res.stop_reason === "refusal") throw new HttpError(422, "This file couldn't be read as a menu.");
  if (res.stop_reason !== "end_turn") throw new HttpError(502, "Reading the menu didn't finish. Please try again.");
  const texts = res.content.filter((b) => b.type === "text");
  const last = texts[texts.length - 1];
  try { return JSON.parse(last.text); } catch { throw new HttpError(502, "Reading the menu didn't finish. Please try again."); }
}

// bytesB64: the file as base64; mediaType: image/jpeg, image/png, image/webp or application/pdf.
export async function readMenu(env, bytesB64, mediaType, food = true) {
  const block = mediaType === "application/pdf"
    ? { type: "document", source: { type: "base64", media_type: "application/pdf", data: bytesB64 } }
    : { type: "image", source: { type: "base64", media_type: mediaType, data: bytesB64 } };
  const out = await ask(env, [block, { type: "text", text: food ? READ_PROMPT : OFFERS_PROMPT }], MENU_SCHEMA);
  const sections = (out.sections || []).map((s) => ({
    section: s.section || "",
    section_ar: s.section_ar || "",
    items: (s.items || []).filter((i) => i && i.name),
  })).filter((s) => s.items.length);
  const text = sections.map((s) => [s.section, ...s.items.map((i) => [i.name, i.description, i.price].filter(Boolean).join(" · "))].filter(Boolean).join("\n")).join("\n\n");
  const text_ar = sections.map((s) => [s.section_ar, ...s.items.map((i) => i.name_ar)].filter(Boolean).join("\n")).join("\n\n");
  return { is_menu: !!out.is_menu && sections.length > 0, sections, text, text_ar };
}

const TRANSLATE_SCHEMA = {
  type: "object",
  properties: { lines: { type: "array", items: { type: "string" } } },
  required: ["lines"],
  additionalProperties: false,
};

// Translates each line of a typed menu into Arabic, for search only.
export async function translateLines(env, lines) {
  if (!lines.length) return [];
  const prompt = `Translate each of these menu lines (dish names, section names and short descriptions) into Arabic, for a search index. Use the usual Arabic name for well-known dishes. Return exactly one Arabic line per input line, in the same order.\n\n${lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}`;
  const out = await ask(env, [{ type: "text", text: prompt }], TRANSLATE_SCHEMA);
  return (out.lines || []).map(String);
}
