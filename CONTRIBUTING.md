# Contributing to **HubL**ocal

Thanks for helping. **HubL**ocal aims to render HubL exactly as HubSpot does, so the
most useful contributions are:

1. **Fidelity bugs:** a template that renders differently on HubSpot. Open an
   issue with the template, the variables or HubDB data it uses, what HubSpot
   rendered, and what **HubL**ocal rendered. A minimal reproduction is best.
2. **Missing HubL features:** filters, functions, tags and variables that
   HubSpot supports. Check [HubL coverage](docs/hubl-coverage.md) and [PLAN.md](PLAN.md) first.
3. **Local stand-ins** for HubSpot features that still show a placeholder, such
   as forms and CTAs.

## Development setup

```console
git clone https://github.com/BigOrangeLab/HubLocal.git
cd HubLocal
npm install
npm test && npm run typecheck
```

You need Node.js 24 or later. Docker is optional; it's only needed to regenerate
the Jinjava comparison results (`oracle/run.sh`).

## The Jinjava comparison

`oracle/cases.json` is a list of `{ name, template, context }` cases.
`oracle/run.sh` renders them with real Jinjava (the open-source engine HubSpot
uses) and writes `oracle/jinjava-results.json`. `npm run oracle` renders the same
cases with **HubL**ocal and reports every difference.

When you change how something renders:

1. Add cases that cover it to `oracle/cases.json`.
2. Run `oracle/run.sh` and commit the updated `jinjava-results.json`.
3. Make `npm run oracle` pass. If a difference is deliberate, add it to
   `oracle/known-differences.json` with the reason.

## The HubSpot comparison

Some behavior exists only on HubSpot: the `hubdb_*` functions,
`format_currency_value`, portal locales, include paths. HubSpot also runs a
newer Jinjava than the published one. `oracle/hubspot-cases.json` covers these,
and `oracle/hubspot-results.json` records what a real portal rendered for them
and for `oracle/cases.json`. `npm run oracle:hubspot` compares against it; no
portal needed.

If you have a HubSpot test portal and the `hs` CLI, you can render new cases
yourself; see [oracle/hubspot/README.md](oracle/hubspot/README.md). If you
don't, put the template and HubSpot's output in your PR description, and a
maintainer will add the case.

When Jinjava and HubSpot disagree, follow HubSpot and record the Jinjava
difference in `oracle/known-differences.json`.

## Pull requests

- Keep each PR focused on one thing, and include tests.
- `npm run typecheck && npm test && npm run oracle && npm run oracle:hubspot`
  must pass. CI runs all four.
- Update the `docs/` pages for any user-visible change, and
  `skills/hublocal/SKILL.md` if it changes how the tool is used. The docs are
  also published at https://bigorangelab.github.io/HubLocal/; preview the site
  with `cd website && npm ci && node build.ts`, then open `website/_site/index.html`.
  The build fails on broken links, and CI runs it on every PR that touches the docs.
- Follow the conventions in [AGENTS.md](AGENTS.md): erasable TypeScript only, an
  SPDX header on every file, SQL built with parameters.

## License

By contributing, you agree that your contributions are licensed under the
GPL-3.0-or-later, the same license as the project.
