// Turns a "New product" issue into a new entry in products.json (+ WebP photo).
// Runs inside the GitHub Action .github/workflows/new-product.yml.
// Env: ISSUE_BODY (required), REPO_ROOT (optional, defaults to the repo root),
// RESULT_FILE (where the markdown comment for the issue is written).

import { readFile, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import Ajv from 'ajv';
import sharp from 'sharp';

const REPO_ROOT = process.env.REPO_ROOT ?? path.resolve(import.meta.dirname, '../..');
const PHOTO_MAX_SIDE = 400;

// Section headings GitHub writes for each issue form field (must match new-product.yml labels).
const LABELS = {
  json: 'Product JSON',
  photo: 'Photo',
};

export class IntakeError extends Error {}

export function parseSections(body) {
  const sections = {};
  let current = null;
  for (const line of body.split(/\r?\n/)) {
    const heading = /^###\s+(.+?)\s*$/.exec(line);
    if (heading) {
      current = heading[1];
      sections[current] = [];
    } else if (current !== null) {
      sections[current].push(line);
    }
  }
  const values = {};
  for (const [key, label] of Object.entries(LABELS)) {
    const raw = sections[label]?.join('\n').trim() ?? '';
    values[key] = raw === '' || raw === '_No response_' ? undefined : raw;
  }
  return values;
}

// Reads the JSON that Gemini returned. Only the known keys are used; id and updatedAt are generated here.
export function fromJsonSection(raw) {
  const unfenced = raw.replace(/^```(?:json)?\s*$/gim, '').trim();
  let data;
  try {
    data = JSON.parse(unfenced);
  } catch {
    throw new IntakeError('"Product JSON" is not valid JSON. Check for missing commas, quotes or brackets.');
  }
  if (typeof data !== 'object' || data === null || Array.isArray(data)) {
    throw new IntakeError('"Product JSON" must be a single JSON object.');
  }
  const text = (value) => (value === undefined || value === null || value === '' ? undefined : String(value));
  // Gemini often writes 0 for a size it cannot read; treat that as "not given".
  const optionalSize = (value) => (value === 0 ? undefined : text(value));
  const per100 = data.per100 ?? {};
  return {
    id: text(data.id),
    name: text(data.name),
    brand: text(data.brand),
    barcode: text(data.barcode),
    unit: text(data.unit),
    kcal: text(per100.kcal),
    protein: text(per100.protein),
    fat: text(per100.fat),
    carbs: text(per100.carbs),
    packageSize: optionalSize(data.packageSize),
    servingSize: optionalSize(data.servingSize),
    ingredients: text(data.ingredientsText),
    photo: text(data.photo),
  };
}

export function parseNumber(label, raw, { required = false, positive = false } = {}) {
  if (raw === undefined) {
    if (required) {
      throw new IntakeError(`"${label}" is required.`);
    }
    return undefined;
  }
  const normalized = raw.replace(/\s/g, '').replace(',', '.');
  if (!/^-?\d+(\.\d+)?$/.test(normalized)) {
    throw new IntakeError(`"${label}" is not a valid number: "${raw}".`);
  }
  const value = Number(normalized);
  if (positive && value <= 0) {
    throw new IntakeError(`"${label}" must be greater than 0.`);
  }
  if (value < 0) {
    throw new IntakeError(`"${label}" cannot be negative.`);
  }
  return value;
}

export function findPhotoUrl(body) {
  const markdown = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/.exec(body);
  if (markdown) {
    return markdown[1];
  }
  const html = /<img[^>]+src="(https?:\/\/[^"]+)"/.exec(body);
  if (html) {
    return html[1];
  }
  return undefined;
}

export function formatProduct(product) {
  const lines = Object.entries(product).map(([key, value]) => {
    const json = key === 'per100'
      ? `{ "kcal": ${value.kcal}, "protein": ${value.protein}, "fat": ${value.fat}, "carbs": ${value.carbs} }`
      : JSON.stringify(value);
    return `      ${JSON.stringify(key)}: ${json}`;
  });
  return `    {\n${lines.join(',\n')}\n    }`;
}

// Inserts a product block as the last element of the "products" array, keeping the rest of the file unchanged.
export function insertProduct(text, block) {
  const closing = text.lastIndexOf('\n  ]');
  if (closing < 0) {
    throw new IntakeError('Could not find the end of the "products" array in products.json.');
  }
  const before = text.slice(0, closing).trimEnd();
  return `${before},\n${block}${text.slice(closing)}`;
}

export function buildProduct(values, existingIds, existingBarcodes, today) {
  const name = values.name;
  if (!name) {
    throw new IntakeError('"Name" is required.');
  }
  if (values.unit !== 'g' && values.unit !== 'ml') {
    throw new IntakeError(`Unit must be "g" or "ml", got: "${values.unit ?? ''}".`);
  }

  const id = values.id;
  if (!id) {
    throw new IntakeError('"id" is required: a short lowercase English slug, e.g. "vegetable-salad-no-mayo".');
  }
  if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) || id.length > 80) {
    throw new IntakeError(`"id" must be a lowercase English slug with dashes (max 80 characters), got: "${id}".`);
  }
  if (id.startsWith('own-')) {
    throw new IntakeError('The identifier cannot start with "own-".');
  }
  if (existingIds.has(id)) {
    throw new IntakeError(`A product with identifier "${id}" already exists. Pick a different id.`);
  }

  if (values.barcode !== undefined && !/^[0-9]{8,14}$/.test(values.barcode)) {
    throw new IntakeError(`Barcode must be 8-14 digits, got: "${values.barcode}".`);
  }
  if (values.barcode !== undefined && existingBarcodes.has(values.barcode)) {
    throw new IntakeError(`Barcode ${values.barcode} is already in the catalog.`);
  }

  const product = { id };
  if (values.barcode !== undefined) {
    product.barcode = values.barcode;
  }
  product.name = name;
  if (values.brand !== undefined) {
    product.brand = values.brand;
  }
  product.unit = values.unit;
  product.per100 = {
    kcal: parseNumber('per100.kcal', values.kcal, { required: true }),
    protein: parseNumber('per100.protein', values.protein, { required: true }),
    fat: parseNumber('per100.fat', values.fat, { required: true }),
    carbs: parseNumber('per100.carbs', values.carbs, { required: true }),
  };
  const packageSize = parseNumber('packageSize', values.packageSize, { positive: true });
  if (packageSize !== undefined) {
    product.packageSize = packageSize;
  }
  const servingSize = parseNumber('servingSize', values.servingSize, { positive: true });
  if (servingSize !== undefined) {
    product.servingSize = servingSize;
  }
  // The photo name comes from the JSON "photo" key; without it, an attached photo is saved as <id>.webp.
  const photoName = values.photo ?? (values.photoUrl !== undefined ? `${id}.webp` : undefined);
  if (photoName !== undefined) {
    if (!/^[A-Za-z0-9._-]+\.webp$/.test(photoName)) {
      throw new IntakeError(`"photo" must be a .webp file name without folders, got: "${photoName}".`);
    }
    product.photo = photoName;
  }
  if (values.ingredients !== undefined) {
    product.ingredientsText = values.ingredients;
  }
  product.updatedAt = today;
  return product;
}

async function downloadPhoto(url) {
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok) {
    throw new IntakeError(`Could not download the photo (HTTP ${response.status}).`);
  }
  return Buffer.from(await response.arrayBuffer());
}

async function convertPhoto(buffer, destination) {
  try {
    await sharp(buffer)
      .rotate()
      .resize({ width: PHOTO_MAX_SIDE, height: PHOTO_MAX_SIDE, fit: 'inside', withoutEnlargement: true })
      .webp({ quality: 82 })
      .toFile(destination);
  } catch {
    throw new IntakeError('The attachment is not an image I can convert. Upload a JPG, PNG or WebP.');
  }
}

function todayInWarsaw() {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Warsaw' }).format(new Date());
}

export async function addProduct({ body, repoRoot = REPO_ROOT, today = todayInWarsaw() }) {
  const productsFile = path.join(repoRoot, 'products.json');
  const schemaFile = path.join(repoRoot, 'products.schema.json');
  const photosDir = path.join(repoRoot, 'photos');

  const sections = parseSections(body);
  if (sections.json === undefined) {
    throw new IntakeError('The "Product JSON" field is empty.');
  }
  const values = { ...fromJsonSection(sections.json) };
  values.photoUrl = findPhotoUrl(body);

  const text = await readFile(productsFile, 'utf8');
  const catalog = JSON.parse(text);
  const existingIds = new Set(catalog.products.map((p) => p.id));
  const existingBarcodes = new Set(catalog.products.map((p) => p.barcode).filter(Boolean));

  const product = buildProduct(values, existingIds, existingBarcodes, today);

  if (product.photo !== undefined && !values.photoUrl && !existsSync(path.join(photosDir, product.photo))) {
    throw new IntakeError(`"photo" is "${product.photo}", but there is no such file in photos/ and no photo is attached.`);
  }

  let photoBuffer;
  if (values.photoUrl) {
    photoBuffer = await downloadPhoto(values.photoUrl);
  }

  // Validate the whole file with the new entry before anything is written to disk.
  const next = insertProduct(text, formatProduct(product));
  const nextCatalog = JSON.parse(next);
  const schema = JSON.parse(await readFile(schemaFile, 'utf8'));
  const ajv = new Ajv({ allErrors: true, strict: false });
  const validate = ajv.compile(schema);
  if (!validate(nextCatalog)) {
    const details = validate.errors.map((e) => `${e.instancePath || '/'} ${e.message}`).join('; ');
    throw new IntakeError(`products.json fails schema validation: ${details}`);
  }
  const ids = nextCatalog.products.map((p) => p.id);
  if (new Set(ids).size !== ids.length) {
    throw new IntakeError('The identifier would be duplicated after the insert. Check the catalog by hand.');
  }

  if (photoBuffer) {
    const photoPath = path.join(photosDir, product.photo);
    if (existsSync(photoPath)) {
      throw new IntakeError(`${product.photo} already exists in photos/.`);
    }
    await convertPhoto(photoBuffer, photoPath);
  }
  await writeFile(path.join(repoRoot, 'products.json'), next);

  return product;
}

function summarize(product) {
  const lines = [
    `Added product \`${product.id}\`.`,
    '',
    `- Name: ${product.name}`,
    `- Per 100 ${product.unit}: ${product.per100.kcal} kcal, protein ${product.per100.protein} g, fat ${product.per100.fat} g, carbs ${product.per100.carbs} g`,
  ];
  if (product.photo) {
    lines.push(`- Photo: \`photos/${product.photo}\``);
  }
  return lines.join('\n');
}

async function main() {
  const body = process.env.ISSUE_BODY ?? '';
  const resultFile = process.env.RESULT_FILE;
  const titleFile = process.env.TITLE_FILE;
  let message;
  let ok = true;
  try {
    if (!body.trim()) {
      throw new IntakeError('The issue body is empty.');
    }
    const product = await addProduct({ body });
    message = summarize(product);
    if (titleFile) {
      await writeFile(titleFile, product.name.replace(/\s+/g, ' ').trim().slice(0, 200));
    }
  } catch (error) {
    ok = false;
    if (!(error instanceof IntakeError)) {
      console.error(error);
    }
    const reason = error instanceof IntakeError ? error.message : 'Unexpected error, see the job log.';
    message = `Product was not added.\n\n${reason}\n\nFix the issue content and open a new issue with the corrected product.`;
  }
  if (resultFile) {
    await writeFile(resultFile, message);
  } else {
    console.log(message);
  }
  process.exitCode = ok ? 0 : 1;
}

await main();
