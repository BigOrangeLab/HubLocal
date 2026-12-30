# Checking against a real HubSpot portal

Open-source Jinjava (`oracle/run.sh`) can't check HubSpot's own additions:
`hubdb_*` functions, `format_currency_value`, portal locales, include paths and
so on. HubSpot also runs a newer Jinjava than the published one. This folder
renders the same cases on a real portal and records what it produced.

| File | What it is |
|---|---|
| `../hubspot-cases.json` | HubSpot-only cases. The Jinjava cases in `../cases.json` are rendered too. |
| `../hubspot-results.json` | What the portal rendered. Committed, so anyone can compare without a portal. |
| `run.ts` | Uploads the cases and renders them on a portal. |
| `portal.json` | The portal's locale and currency, and the folder the cases go in. |
| `fixtures/` | Partials the include cases use, test modules (`*.module/`) for the module cases, and a test theme (`hl_theme/`) for the theme cases, uploaded to `<folder>/cases/_fx/`. A case with `"dir": "_fx/hl_theme/templates"` is rendered from that folder, inside the theme. A case with `"templateType": "email"` is uploaded as an email template, and `npm run oracle:hubspot` renders it with `pageType: "email"`. |
| `hubdb/` | Snapshots (HubDB v3 API JSON) of the tables the HubDB cases read; `compare.ts` loads them into SQLite. |
| `hubdb-setup/` | The input used to create those tables with `hs hubdb create`. The snapshots have more by now: see step 2 [below](#re-rendering-on-a-portal). |
| `crm-snapshot.ts` | Refreshes `crm.json` from the portal, trimmed. |
| `dynamic-check.ts` | Compares HubDB dynamic pages (listing, row and child-row pages) with a published page made from `fixtures/hl_dynamic.html` (#36). `--write` records what the page printed; `--offline` compares with that recording. Its header says how to set up the page. |
| `dynamic-results.json` | What the published dynamic pages printed. |
| `crm-setup.ts` | Creates the made-up CRM records the `crm_paging_*`, `crm_currency_decimals`, `crm_sort_missing_values`, `crm_product_defaults` and `crm_number_filter_text` cases read: contacts `Test01`–`Test12 Hublocaltest` (`hublocal-testNN@example.com`), a `HubLocal Test Co` company, `hublocal-test-*` deals and a product. Needs a key with CRM write scopes, or make the same records by hand. If the key can't read products, pass `crm-snapshot.ts` a `--products <file>` with the products API responses. |
| `crm.json` | CRM snapshot (the `crm import` format) for the `crm_*` cases: HubSpot's sample records (the HubSpot company, its two sample contacts and one deal) and the made-up records from `crm-setup.ts`, with property definitions trimmed to name, label and type except for those the cases read. Every definition is kept, because their number decides the HashMap order of `crm_property_definitions`. |
| `content.json` | The files the `hs_file_*` cases read: a test image and PDF uploaded to the portal's file manager (`hublocal-conformance/files`), as the Files v3 API gives them. |
| `known-differences.json` | Accepted differences, each with its reason. |

## Comparing (no portal needed)

```console
npm run oracle:hubspot        # add -- -v to show known differences
```

CI runs this on every push.

## Re-rendering on a portal

You need the HubSpot CLI (`hs`) authenticated for a **test portal**. The script
uploads one page template per case to the folder named in `portal.json`.

1. Set `locale`, `currency` and `timeZone` in `portal.json` to the portal's own settings.
   HubSpot formats numbers and dates in the portal's language.
2. Once per portal, create the HubDB tables, tags first:

   ```console
   hs hubdb create --path oracle/hubspot/hubdb-setup/hublocal_conf_tags.json -a <account>
   ```

   Then put the new tags table's id and row ids into `hubdb-setup/hublocal_conf.json`
   (`foreignTableId`, and the `tags` values), and create that table too. Snapshot
   both tables into `hubdb/` with `GET /cms/v3/hubdb/tables/<id>` and `/rows`.
   Remove account details (`portalId`, user ids) before committing them.

   The live tables were extended in HubSpot after they were created, so the
   setup files don't cover everything. Match the snapshots in `hubdb/`: in
   `hublocal_conf`, the `summary` and `photo` columns, the `third` row, child
   tables turned on with the tags table as the `first` row's child, and the
   columns mapped to meta tags (`dynamicMetaTags`); in `hublocal_conf_tags`, the
   rows' paths and names, and its own mapping.
3. The `crm_*` cases read HubSpot's sample CRM records (a new portal has them:
   the HubSpot company and two "(Sample Contact)" contacts), by id. On another
   portal, change the ids in those cases and in `crm-snapshot.ts`, and refresh
   `crm.json` with `node oracle/hubspot/crm-snapshot.ts -a <account>`, which
   keeps only those records and the properties the cases read. Don't commit a
   full `crm pull --out` file: it has every property of every record.
   Set `timeZone` in `portal.json` to the portal's time zone; CRM dates use it.
4. Render:

   ```console
   npm run oracle:hubspot:run -- -a <account>               # every case
   npm run oracle:hubspot:run -- -a <account> --only a,b    # just these cases
   ```

How rendering works: `hs cms upload` uploads the templates. The template's
`previewKey` comes from `/designmanager/v1/templates/by-path/<path>`. The
template-preview URL is signed with `/url-signer-rest/v1/signing`. Fetching the
signed URL returns the rendered page. Each case's output sits between
`@@CASE@@` and `@@END@@` markers.

A template HubSpot can't render at all comes back as an empty page. It is
recorded as `"output": "", "blankPage": true`.

In a case template, `{{FOLDER}}` stands for `<folder>/cases`, for absolute
include paths.

## Adding a case

Add it to `../hubspot-cases.json` (or to `../cases.json` if open-source Jinjava
should agree), run it with `--only`, then fix hublocal until
`npm run oracle:hubspot` passes. Commit the updated `hubspot-results.json`.
