# Drag-and-drop areas

**HubL**ocal renders `{% dnd_area %}` and the tags inside it the way HubSpot
renders a template's drag-and-drop area before anyone edits the page:

```hubl
{% dnd_area "main" class="body" %}
  {% dnd_section padding={"top": 40} %}
    {% dnd_column width="8" offset="0" %}
      {% dnd_row %}
        {% dnd_module path="../modules/hero" heading="Welcome" %}{% end_dnd_module %}
      {% end_dnd_row %}
    {% end_dnd_column %}
    {% dnd_column width="4" offset="8" %}
      {% dnd_row %}
        {% dnd_module path="../modules/card" %}
          {% module_attribute "text" %}Hello, {{ contact.firstname }}{% end_module_attribute %}
        {% end_dnd_module %}
      {% end_dnd_row %}
    {% end_dnd_column %}
  {% end_dnd_section %}
{% end_dnd_area %}
```

The output is HubSpot's grid of nested `<div>`s (`container-fluid`,
`row-fluid-wrapper`, `widget-span`, ...), with the same numbering, class names
and blank lines. The behaviour described here was checked on a real HubSpot
portal (the `dnd_*` cases in `oracle/hubspot-cases.json`) unless it says
otherwise.

On HubSpot, once someone edits the page, the editor's saved layout replaces
what the template says. That's stored in the portal: **HubL**ocal renders the
template's layout, unless you render a page pulled from HubSpot, which prints
its saved layout with the same markup (see
[Rendering a pulled page](content.md#rendering-a-pulled-page)).

## What goes where

| Tag | Goes in | Holds |
|---|---|---|
| `dnd_area "name"` | the template | sections |
| `dnd_section` | an area | columns or modules |
| `dnd_column` | a section or a row | rows |
| `dnd_row` | a column | columns or modules |
| `dnd_module` | a section or a row | `module_attribute` tags |

HubSpot reads the tags inside an area as a layout, not as template code:

- A tag in the wrong place (a row directly in a section, a module directly in a
  column) is dropped with everything in it, and doesn't count in the numbering.
- Text, `{{ }}`, `{% if %}`, `{% for %}` and everything inside them are
  ignored. A section inside a `for` loop isn't rendered at all.
- A section or row stays where it is in the source, even with an `offset`.
- In a `dnd_module`'s body, only `module_attribute` tags count. A `set` there
  doesn't run, and a `module_attribute` inside an `if` is ignored.
- `dnd_*` tags outside an area render nothing.

**HubL**ocal warns about each of these.

## Arguments

Arguments work as they do for [`{% module %}`](modules.md#tag-arguments): they
aren't HubL expressions, and **an unquoted value swallows the arguments after
it** unless a comma ends it. `width=8 offset=4` sets neither; write
`width="8" offset="4"`, or `width=8, offset=4`.

- `dnd_area`: the name comes first. `class` is added to the outer `<div>`.
- `dnd_column` and `dnd_module`: `width` (default 12) and `offset` (default 0)
  on a 12-column grid. A value that isn't a whole number is ignored, with a
  warning. Elements side by side are printed in offset order. If
  any of them overlap or go past column 12, HubSpot renders nothing for the
  whole area. Two columns with no offsets overlap, so give every one after the
  first an offset.
- `dnd_module`: `path` and field values, as for `{% module %}`. A name is
  ignored, as on the other dnd tags: the module is called `<area>-module-<n>`, so its wrapper is
  `hs_cos_wrapper_main-module-3`. `{% module_attribute "field" %}...{% end_module_attribute %}`
  in the body sets a field to the rendered text. An argument in the tag beats a
  `module_attribute` for the same field (**HubL**ocal warns), and the last
  `module_attribute` for a field wins; see
  [module_block](modules.md#module_block-and-module_attribute).

## Numbering and style classes

- `row-number-<n>` counts sections and rows together, in source order.
- Columns and modules share one count, used in module names and column classes.
- Style arguments add classes, which HubSpot's generated CSS targets:

| Argument | Class |
|---|---|
| `padding`, `margin` | `-padding`, `-margin` |
| `background_color`, `background_image` | `-background-color`, `-background-image`, plus `-background-layers` |
| `max_width`, `full_width` | `-max-width-section-centering`, `-force-full-width-section` |
| `vertical_alignment` | `-vertical-alignment`, also on the columns and modules directly inside |

Sections, columns and rows take these. A module's own style arguments add no
classes, `vertical_alignment` included; a module only gets
`-vertical-alignment` from its parent. HubSpot
probably handles `background_linear_gradient` too; **HubL**ocal doesn't add a
class for it yet.

The class starts with `<area>-row-<i>` for the i-th section (from 0),
`<area>-column-<n>` for a column, `<column>-row-<j>` for the j-th row in a
column, and `<area>-module-<n>` for a module. Empty or false values add
nothing. `full_width` together with `max_width` drops every style class except
vertical alignment. The classes come out in the order of a Java `HashSet`, as
on HubSpot. From a template's arguments, **HubL**ocal doesn't generate the
CSS behind them. For a page pulled with `hublocal content pull` and rendered
with `--page`, it does print the CSS behind the saved styles, as HubSpot does:
see [Styles saved in the editor](content.md#styles-saved-in-the-editor).
