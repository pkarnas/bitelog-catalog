# bitelog-catalog

Personal product catalog for the **bitelog** Android app: products with nutrition values per 100 g/ml,
package size and a small photo, kept as plain JSON plus WebP files. The repo is public so the app can
download the catalog from `raw.githubusercontent.com` without credentials. The app only reads it;
the catalog is edited by hand.

No license is granted. This is personal data for my own use.

## Layout

- `products.json` - the whole catalog in one file
- `products.schema.json` - JSON Schema; editors (IntelliJ, VS Code) validate `products.json` through its `$schema` key
- `photos/<name>.webp` - product photos

## Format

```json
{
  "$schema": "./products.schema.json",
  "schemaVersion": 1,
  "products": [
    {
      "id": "natural-skyr",
      "barcode": "5900000000000",
      "name": "Skyr naturalny",
      "brand": "Piątnica",
      "unit": "g",
      "per100": { "kcal": 63, "protein": 11, "fat": 0.2, "carbs": 4 },
      "packageSize": 150,
      "servingSize": 150,
      "photo": "natural-skyr.webp",
      "updatedAt": "2026-12-11"
    }
  ]
}
```

The barcode above is made up.

| Field | Required | Notes |
|---|---|---|
| `id` | yes | Stable and unique. Never change it after a rename. Must not start with `own-`. |
| `name` | yes | Free text. Names do not have to be unique. |
| `unit` | yes | `g` or `ml`. Applies to `per100`, `packageSize` and `servingSize`. |
| `per100` | yes | `kcal`, `protein`, `fat`, `carbs` per 100 g or 100 ml. 0 is allowed, negative is not. |
| `updatedAt` | yes | ISO date. Bump it whenever the product or its photo changes. |
| `barcode` | no | Text, 8-14 digits. Unique in the file. |
| `brand` | no | Free text. |
| `packageSize` | no | Whole package content in `unit`. |
| `servingSize` | no | Typical serving in `unit`. The app suggests 100 when missing. |
| `photo` | no | WebP file in `photos/`, longer side about 400 px. |

The schema cannot check that `id` and `barcode` are unique. The app rejects the whole file when it finds
a duplicate or any invalid product, and keeps the last good catalog.

## Adding a product from your phone

1. In GitHub (app or browser), open **Issues > New issue > New product**.
2. Paste the JSON object from Gemini into **Product JSON** and drag the photo into **Photo** (leave it empty if there is none). Gemini prompt:

   > Read the product on the photo. Return only one JSON object in a ```json block, with keys: id (short lowercase English slug with dashes, e.g. vegetable-salad-no-mayo), photo (id + .webp), name, brand, barcode (text, digits only), unit ("g" or "ml"), per100 {kcal, protein, fat, carbs} per 100 g or ml, packageSize, servingSize (in unit), ingredientsText. Omit any key you cannot read. No other keys.
3. Submit. The `New product intake` workflow appends the entry to `products.json`, converts the photo to WebP (longer side 400 px, saved as `photos/<photo>`, where `<photo>` is the `photo` key from the JSON, or `<id>.webp` when the JSON has none), commits to `main` and comments on the issue with the result. On success the issue is closed; on failure it gets the `needs-attention` label and the comment explains what to fix.

Only the repository owner's issues are processed.

The intake logic lives in `.github/product-intake/add-product.mjs`. To test it locally, run it with `ISSUE_BODY` set to the issue text and `REPO_ROOT` pointing at a copy of the repo, so the real catalog is not touched.

## Updating

1. Edit `products.json` and add photos to `photos/`. The editor should show no schema errors.
2. Commit and push to `main`.
3. In the app, open Settings and refresh the catalog. GitHub may serve the old file for a few minutes.
