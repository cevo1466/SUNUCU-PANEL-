/**
 * Arayüzdeki Türkçe metinleri çıkarır ve İngilizce sözlükle (src/lib/i18n/en.ts) karşılaştırır.
 *   node scripts/i18n.mjs            eksik metni varsa yazar ve hata koduyla biter
 *   node scripts/i18n.mjs --all      bütün metinleri JSON olarak yazar
 * Metin çalışma zamanındakiyle (jsx-runtime) aynı kurala göre toplanır: değişen her parça `{}` olur.
 */
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

process.removeAllListeners("warning");

const ts = createRequire(import.meta.url)("typescript");
const root = path.resolve(import.meta.dirname, "..");
const PROPS = new Set(JSON.parse(/TEXT_PROPS = (\[[\s\S]*?\]) as const/.exec(fs.readFileSync(path.join(root, "src/lib/i18n/props.ts"), "utf8"))[1].replace(/,\s*\]/, "]")));
const RAW = new Set(["script", "style", "pre", "code", "textarea"]);
const TURKISH = /[çğıöşüÇĞİÖŞÜ]/;
const LETTER = /\p{L}/u;
const found = new Map();
const sums = [];
/** Türkçe harf taşımayan ve ekrana gittiği kesin olmayan metinler; yalnız --doubtful ile listelenir. */
const doubtful = new Set();

const clean = (text) => text.replace(/\s+/g, " ").trim();
/** JSX metninin React'e ulaşan hâli: satır başı ve sonundaki boşluklar düşer. */
function jsxText(node) {
  const lines = node.text.split("\n");
  const kept = lines.map((line, i) => (i ? line.replace(/^[\t ]+/, "") : line)).map((line, i) => (i < lines.length - 1 ? line.replace(/[\t ]+$/, "") : line)).filter(Boolean).join(" ");
  return kept.replace(/&(\w+|#\d+);/g, (all, name) => ({ amp: "&", apos: "'", quot: '"', lt: "<", gt: ">", nbsp: "\u00a0", middot: "·", rarr: "→" })[name] ?? all);
}
const isText = (node) => ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node);
const template = (node) => node.head.text + node.templateSpans.map((span) => `{}${span.literal.text}`).join("");
const tagOf = (node) => (ts.isJsxElement(node) ? node.openingElement : node).tagName?.getText() ?? "";
function verbatim(node) {
  for (let up = node; up; up = up.parent) {
    if (!ts.isJsxElement(up) && !ts.isJsxSelfClosingElement(up)) continue;
    const open = ts.isJsxElement(up) ? up.openingElement : up;
    if (RAW.has(tagOf(up)) && up !== node) return true;
    if (open.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === "translate" && p.initializer?.text === "no")) return up === node || true;
    return false;
  }
  return false;
}
function add(text, file, visible) {
  const body = clean(text);
  if (!LETTER.test(body.replaceAll("{}", ""))) return;
  if (!visible && !TURKISH.test(body)) {
    doubtful.add(body);
    return;
  }
  // Adres, sınıf adı, dosya yolu gibi teknik değerler çevrilmez.
  if (!TURKISH.test(body) && (/^[\w.\-/:@#{}*~$()|]+$/.test(body) && !/^[A-Z][a-z]+$/.test(body))) return;
  if (!found.has(body)) found.set(body, new Set());
  found.get(body).add(file);
}
function skipLiteral(node) {
  const up = node.parent;
  if (ts.isImportDeclaration(up) || ts.isExportDeclaration(up) || ts.isLiteralTypeNode(up)) return true;
  if (ts.isCallExpression(up) && /^(console\.|new RegExp|.*\.(includes|startsWith|endsWith|split|replace|replaceAll|test|localeCompare|indexOf))/.test(up.expression.getText())) return true;
  if (ts.isBinaryExpression(up) && [ts.SyntaxKind.EqualsEqualsEqualsToken, ts.SyntaxKind.ExclamationEqualsEqualsToken].includes(up.operatorToken.kind)) return true;
  if (ts.isJsxAttribute(up)) return !PROPS.has(up.name.getText());
  return ts.isPropertyAssignment(up) && up.name === node;
}
/** Metnin görünür bir yere (JSX çocuğu ya da metin özelliği) gittiği kesin mi? Türkçe harf taşımayan kelimeler yalnız o zaman alınır. */
function visible(node) {
  let up = node.parent;
  while (up && (ts.isConditionalExpression(up) || ts.isParenthesizedExpression(up) || (ts.isBinaryExpression(up) && ["&&", "||", "??"].includes(up.operatorToken.getText())))) {
    if (ts.isConditionalExpression(up) && up.condition === node) return false;
    node = up; up = up.parent;
  }
  if (!up) return false;
  if (ts.isJsxExpression(up)) return ts.isJsxAttribute(up.parent) ? PROPS.has(up.parent.name.getText()) : true;
  if (ts.isJsxAttribute(up)) return PROPS.has(up.name.getText());
  if (ts.isPropertyAssignment(up)) return /^(title|label|text|hint|note|description|name|heading|placeholder|confirmLabel)$/.test(up.name.getText());
  return false;
}
const isPlus = (node) => ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken;
const parens = (node) => (ts.isParenthesizedExpression(node) ? parens(node.expression) : node);
/** "bir " + "iki" toplamının parçaları: ekrana tek metin olarak gelir. */
const operands = (node) => (isPlus(node) ? [...operands(parens(node.left)), ...operands(parens(node.right))] : [node]);
function visit(node, file) {
  if (isPlus(node)) {
    const parts = operands(node);
    if (parts.some(isText) || parts.some(ts.isTemplateExpression)) {
      const whole = parts.map((part) => (isText(part) ? part.text : ts.isTemplateExpression(part) ? template(part) : "{}"));
      if (process.argv.includes("--sums")) sums.push(whole);
      if (!skipLiteral(node) && !verbatim(node)) add(whole.join(""), file, visible(node));
      for (const part of parts) if (!isText(part)) ts.forEachChild(part, (kid) => visit(kid, file));
      return;
    }
  }
  if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
    if (!(ts.isJsxElement(node) && RAW.has(tagOf(node))) && !(ts.isJsxElement(node) && node.openingElement.attributes.properties.some((p) => ts.isJsxAttribute(p) && p.name.getText() === "translate" && p.initializer?.text === "no"))) {
      const kids = node.children.filter((kid) => !(ts.isJsxText(kid) && !jsxText(kid).length) && !(ts.isJsxExpression(kid) && !kid.expression));
      const texts = kids.filter((kid) => ts.isJsxText(kid));
      if (texts.some((kid) => LETTER.test(kid.text))) {
        const joined = kids.map((kid) => (ts.isJsxText(kid) ? jsxText(kid) : ts.isJsxExpression(kid) && isText(kid.expression) ? kid.expression.text : "{}")).join("");
        // Koşullu parça çizilmeyebilir: o zaman cümle eksik kalır, parçalar tek tek aranır.
        const optional = kids.some((kid) => ts.isJsxExpression(kid) && (ts.isBinaryExpression(kid.expression) && kid.expression.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken || /\.map\(|: null|\? null/.test(kid.expression.getText())));
        // Simge + tek metin: cümle değil, metnin kendisi aranır.
        const icons = kids.every((kid) => ts.isJsxText(kid) || ts.isJsxSelfClosingElement(kid)) && texts.length === 1;
        if (kids.length > 1 && !optional && !icons) add(joined, file, true);
        else for (const kid of texts) add(jsxText(kid), file, true);
      }
    } else return;
  }
  if (isText(node) && !skipLiteral(node) && !verbatim(node)) add(node.text, file, visible(node));
  if (ts.isTemplateExpression(node) && !skipLiteral(node) && !verbatim(node)) add(template(node), file, visible(node));
  ts.forEachChild(node, (kid) => visit(kid, file));
}
function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === "i18n" ? [] : walk(full);
    return /\.tsx?$/.test(entry.name) && !/\.test\.|self-test/.test(entry.name) ? [full] : [];
  });
}
const sources = process.argv.includes("--api") ? path.resolve(root, "../api/src") : path.join(root, "src");
const shared = process.argv.includes("--api") ? [] : walk(path.resolve(root, "../../packages/shared/src"));
for (const file of [...walk(sources), ...shared]) visit(ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS), path.relative(sources, file));

const { EN } = await import(`${path.join(root, "src/lib/i18n/en.ts")}`);
const missing = [...found].filter(([text]) => !(text in EN));
if (process.argv.includes("--all")) console.log(JSON.stringify(Object.fromEntries([...found].map(([text, files]) => [text, [...files]])), null, 1));
else if (process.argv.includes("--doubtful")) console.log(JSON.stringify([...doubtful].filter((text) => !(text in EN))));
else if (process.argv.includes("--sums")) console.log(JSON.stringify(sums));
else if (process.argv.includes("--missing")) console.log(JSON.stringify(Object.fromEntries(missing.map(([text, files]) => [text, [...files]])), null, 1));
else {
  console.log(`arayüz metni: ${found.size}, İngilizcesi eksik: ${missing.length}`);
  for (const [text, files] of missing.slice(0, 40)) console.log(`  ${[...files][0]}: ${text.slice(0, 140)}`);
  process.exitCode = missing.length ? 1 : 0;
}
