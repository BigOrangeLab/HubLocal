# CRM objects

HubL can read records from the CRM: contacts, companies, deals, custom
objects and so on. **HubL**ocal keeps a copy of them in the same SQLite file as
HubDB, so these functions work offline:

```hubl
{% set company = crm_object("company", 341162154729, "name,domain") %}
<h1>{{ company.name }}</h1>

{% for c in crm_associations(company.id, "HUBSPOT_DEFINED", 280, "order=lastname", "firstname,lastname").results %}
  <p>{{ c.firstname }} {{ c.lastname }}</p>
{% endfor %}
```

What's described here was checked on a real HubSpot portal (the `crm_*` cases in
`oracle/hubspot-cases.json`) unless it says otherwise.

## Loading records

```console
hublocal crm pull --account my-portal                  # contacts, companies, deals, tickets, products
hublocal crm pull contact company --account my-portal  # just these types
HUBSPOT_ACCESS_TOKEN=... hublocal crm pull deal        # with a service key or private app token
hublocal crm pull --account my-portal --out crm.json   # a snapshot file instead of the database
hublocal crm import crm.json [--replace]
hublocal crm list
hublocal crm query contact "lifecyclestage=lead&order=lastname"
```

`crm pull` only reads from HubSpot. It copies every record of each type with all
their properties, the property definitions, and the associations between the
types it copies. A token needs the `crm.objects.*.read` and `crm.schemas.*.read`
scopes for those types. A pull replaces what the database held for those
types, and the associations between them; associations with types you didn't
pull are kept. Associations take one request per record and type pair, so a
large portal takes a while.

A snapshot file looks like this. `results` works in place of `records`, so you
can paste in a CRM v3 list response:

```json
{
  "types": {
    "company": {
      "properties": [{ "name": "name", "label": "Company name", "type": "string", "fieldType": "text" }],
      "records": [{ "id": "5", "properties": { "name": "Acme", "domain": "acme.test" } }]
    }
  },
  "associations": [
    { "fromType": "company", "fromId": "5", "toType": "contact", "toId": "10", "typeId": 280 }
  ]
}
```

`hublocal render` reads CRM data from the database given by `--db` (by default
`./hublocal.sqlite`), the same as HubDB. Pass `--timezone` with the portal's
time zone (`America/New_York`): HubSpot shows CRM dates in it.

## Functions

| Function | Gives |
|---|---|
| `crm_object(type, id_or_query, properties, formatting)` | one record, or `{}` |
| `crm_objects(type, query, properties, formatting)` | `{has_more, offset, total, results}` |
| `crm_associations(id, category, type_id, query, properties, formatting)` | the same, for the records `id` is associated with |
| `crm_property_definition(type, name)` | a property's definition |
| `crm_property_definitions(type, names)` | a list of definitions (all of them without `names`) |

- **Types** are singular names, in any case: `contact`, `company`, `deal`,
  `ticket`, `product`, or a custom object's name. HubSpot returns nothing for
  `"companies"` or for type ids such as `"0-2"`; **HubL**ocal warns.
- **`id_or_query`** is a record id (a whole number, `341162154729.0` too, or
  digits in a string) or a query. With a query, `crm_object` gives the first
  match. With an empty one, HubSpot returns nothing.
- **`properties`** is a comma-separated list. Without it, a record shows the
  type's defaults:
  - contacts: `firstname`, `lastname`, `email`, `createdate`;
  - companies: `name`, `domain`, `website`, `createdate`;
  - deals: `dealname`, `amount`, `closedate`, `pipeline`, `dealstage`, `createdate`;
  - products: `name`, `price`, `description`, `createdate`.

  For other types (tickets, custom objects), **HubL**ocal shows every property
  it has, because the portal had no records of them to check.
- **`category`** is `"HUBSPOT_DEFINED"` for HubSpot's association types, or
  `"USER_DEFINED"` for labels you made. It must match exactly, case included,
  or HubSpot returns nothing. **`type_id`** is the association type's
  number, such as 280 for a company's contacts. `GET /crm/v4/associations/{from}/{to}/labels`
  lists them.
- With an unknown `type_id`, HubSpot returns nothing. **HubL**ocal knows the
  type ids that appear in the data it pulled.
- A missing record is `{}`, which is false in an `if`. An id with no
  associations gives an empty result.

## What a record looks like

```
{firstname=Maria, createdate=8/20/26, id=538462742226, email=emailmaria@hubspot.com}
```

- Its keys are the properties asked for, plus those a query filters on, plus
  `id`. They print in Java `HashMap` order, as on HubSpot. Keys that share a
  bucket came out alphabetically (`firstname` before `website`, whichever was
  asked for first); that's the one such pair checked.
- Properties with no value are left out, so `c.city is none` is true.
- `id` is a number. Every property, `hs_object_id` included, is a string.
- With `formatting` on (the default):
  - dates print as a short US date (`8/20/26`), in the portal's time zone
    (`--timezone`, UTC by default): `2026-08-21T03:46Z` was `8/20/26` on a
    New York portal;
  - enumeration values print as their labels (`Lead`, not `lead`);
  - amounts print with the currency symbol (`$0`). An amount is a number
    property whose definition has `showCurrencySymbol`, such as a deal's
    `amount`; other numbers print as they are.

  HubSpot formatted them this way even on a portal whose language was
  Serbian. It may follow an account setting; **HubL**ocal always uses US
  English, and the `--currency` option for the currency.
- Whole amounts print bare (`$0`, `$1,000`) and others with cents, rounded to
  two places (`$1,234.50`, `$0.99`, `$1,234.57`), as on HubSpot. Not checked:
  an amount that rounds to a whole number (`0.999`, which **HubL**ocal prints
  as `$1.00`), negative amounts, and currencies whose usual decimals aren't 2.
- With `formatting` set to `false`, dates are milliseconds since 1970, and
  enumerations their internal values.

`crm_property_definition` gives the definition as `crm pull` stored it, which
is the shape the CRM v3 properties API returns. HubSpot's own has more keys
(and the portal id), but `name`, `label`, `type`, `fieldType` and `options`
are the same. `crm_property_definitions` lists them in HashMap order,
as HubSpot does.

## Queries

```
prop=value&prop__op=value&order=prop&order=-prop&limit=10&offset=20
```

| Operator | Matches |
|---|---|
| `prop=v`, `prop__eq=v` | equal, ignoring case. Enumerations compare their internal value exactly: `lifecyclestage=lead` matches, `lifecyclestage=Lead` doesn't |
| `__neq` | not equal; records with no value match |
| `__lt`, `__lte`, `__gt`, `__gte` | numbers as numbers; a value that isn't a number (`amount__gt=abc`) matches nothing. Dates only as milliseconds since 1970 (`createdate__lt=1787257243500`): any other value on a date property, such as `2026-08-20`, matches nothing |
| `__in`, `__nin` | one of / none of a comma-separated list, ignoring case; `__nin` matches records with no value |
| `__contains` | every word of the value is a word of the property, in any order and ignoring case: `hubspot` and `hubspot.com` match `bh@hubspot.com`, `spot.com` doesn't |
| `__is_null`, `__not_null` | no value / a value |

These are different from HubDB's queries:

- **`__icontains`, `__startswith` and other HubDB operators don't exist.**
  HubSpot ignores those filters, so every record passes them. A filter on a
  property that doesn't exist is ignored too. **HubL**ocal warns about both.
- A property a filter names is added to each result, even when the filter is
  ignored.
- Sorting is `order=prop` or `orderBy=prop` (repeatable, `-` for descending).
  Without it, records come in id order. A record with no value sorts as the
  smallest: first with `order=prop`, last with `order=-prop`. Records that tie
  keep their order in both directions.
- Values are percent-decoded (`%20`), but `+` stays a plus sign, unlike in a
  URL: `lastname=Johnson+(Sample+Contact)` matched nothing on HubSpot.
- 10 records by default, and `limit=0` means the default, as on HubSpot.
  For `limit=500` HubSpot returned all 12 records the portal had, so its
  maximum is at least 12. **HubL**ocal returns at most 100 at a time, which
  wasn't checked.
- In the result, `offset` is where the next page starts, and `has_more` says
  whether there is one.
