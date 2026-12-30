# HubL coverage

Every filter, function and expression test in HubSpot's HubL reference
(December 2026), and whether **HubL**ocal has it. "yes" means it is
implemented. What HubSpot returns was checked on a portal where a case in
`oracle/hubspot-cases.json` covers it, and otherwise follows Jinjava. A
"stand-in" gives an empty value and a warning, because the function needs
HubSpot's servers. Functions that read portal data (blog posts, files, ...)
need it [pulled or imported](cli.md) first.

HubL also has filters and tests the reference doesn't list, and **HubL**ocal has
them too: the filters `b64encode`, `b64decode`, `ipv4`, `ipv6`, `escapejs` and
the short names `e`, `d` and `count`, and the tests `true`, `false`, `in` and the
comparisons (`eq`, `ne`, `lt`, `le`, `gt`, `ge` and their symbols). See
[Filters and tests](filters-and-tests.md).

Methods on lists and dicts (`append`, `pop`, `update`, ...) aren't listed; see
[Templates](templates.md).

## Filters

| Filter | HubLocal |
|---|---|
| `abs` | yes |
| `add` | yes |
| `attr` | yes |
| `batch` | yes |
| `between_times` | yes |
| `bool` | yes |
| `capitalize` | yes |
| `center` | yes |
| `convert_rgb` | yes |
| `cut` | yes |
| `datetimeformat` | yes |
| `default` | yes |
| `dictsort` | yes |
| `difference` | yes |
| `divide` | yes |
| `divisible` | yes |
| `escape_html` | yes |
| `escape_attr` | yes |
| `escape_jinjava` | yes |
| `escape_js` | yes |
| `escape_url` | yes |
| `escapejson` | yes |
| `filesizeformat` | yes |
| `first` | yes |
| `float` | yes |
| `forceescape` | yes |
| `format` | yes |
| `format_currency` | yes |
| `format_currency_value` | yes |
| `format_date` | yes |
| `format_datetime` | yes |
| `format_number` | yes |
| `format_time` | yes |
| `fromjson` | yes |
| `geo_distance` | yes (filter: a HubDB location's distance; function: HubSpot's 0.0 stub) |
| `groupby` | yes |
| `indent` | yes |
| `int` | yes |
| `intersect` | yes |
| `ipaddr` | yes |
| `join` | yes |
| `last` | yes |
| `length` | yes |
| `list` | yes |
| `log` | yes |
| `lower` | yes |
| `map` | yes |
| `md5` | yes |
| `minus_time` | yes |
| `multiply` | yes |
| `plus_time` | yes |
| `pprint` | yes |
| `random` | yes |
| `regex_replace` | yes |
| `reject` | yes |
| `rejectattr` | yes |
| `render` | yes |
| `replace` | yes |
| `reverse` | yes |
| `root` | yes |
| `round` | yes |
| `safe` | yes |
| `sanitize_html` | yes |
| `select` | yes |
| `selectattr` | yes |
| `shuffle` | yes |
| `slice` | yes |
| `sort` | yes |
| `split` | yes |
| `string` | yes |
| `striptags` | yes |
| `strtodate` | yes |
| `strtotime` | yes |
| `sum` | yes |
| `symmetric_difference` | yes |
| `title` | yes |
| `tojson` | yes |
| `trim` | yes |
| `truncate` | yes |
| `truncatehtml` | yes |
| `unescape_html` | yes |
| `union` | yes |
| `unique` | yes |
| `unixtimestamp` | yes |
| `upper` | yes |
| `urlencode` | yes |
| `urldecode` | yes |
| `urlize` | yes |
| `wordcount` | yes |
| `wordwrap` | yes |
| `xmlattr` | yes |

## Functions

| Function | HubLocal |
|---|---|
| `blog_all_posts_url` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_author_url` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_authors` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_by_id` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_page_link` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_popular_posts` | yes, from a local blog ([Blogs](blog.md)); HubSpot's ranking uses page views, which a local copy lacks |
| `blog_post_archive_url` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_post_by_id` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_recent_author_posts` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_recent_posts` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_recent_tag_posts` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_recent_topic_posts` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_tag_url` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_tags` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_topics` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `blog_total_post_count` | yes, from a local blog ([Blogs](blog.md)), checked on a portal |
| `color_contrast` | yes |
| `color_variant` | yes |
| `content_by_id` | yes (`hublocal content`; also blog posts and listing pages from `hublocal blog`) |
| `content_by_ids` | yes (`hublocal content`; also blog posts and listing pages; in Java HashMap order of the ids) |
| `crm_associations` | yes |
| `crm_object` | yes |
| `crm_objects` | yes |
| `crm_property_definition` | yes |
| `crm_property_definitions` | yes |
| `cta` | stand-in: `""` with a warning |
| `file_by_id` | yes (`hublocal content`; the FileMetadata bean a portal gives) |
| `files_by_ids` | yes (`hublocal content`; in Java HashMap order of the ids) |
| `flag_content_for_access_check` | yes (preview values) |
| `follow_me_links` | yes (`followMeLinks` in `--site`) |
| `format_address` | yes |
| `format_company_name` | yes |
| `format_name` | yes |
| `format_date` | yes |
| `format_datetime` | yes |
| `format_time` | yes |
| `geo_distance` | yes (filter: a HubDB location's distance; function: HubSpot's 0.0 stub) |
| `get_asset_url` | yes |
| `get_public_template_url_by_id` | stand-in: `""` with a warning |
| `hubdb_table` | yes |
| `hubdb_table_column` | yes |
| `hubdb_table_row` | yes |
| `hubdb_table_rows` | yes |
| `include_default_custom_css` | yes (preview values) |
| `load_translations` | yes |
| `locale_name` | yes |
| `menu` | yes |
| `module_asset_url` | yes (preview values) |
| `namespace` | yes |
| `oembed` | stand-in: null with a warning (no network calls) |
| `personalization_token` | yes (preview values) |
| `postal_location` | stand-in: null with a warning (HubSpot geocodes) |
| `range` | yes |
| `require_css` | yes |
| `require_personalization_properties` | yes (preview values) |
| `require_js` | yes |
| `resize_image_url` | yes |
| `super` | yes (in blocks) |
| `today` | yes |
| `to_local_time` | yes |
| `topic_cluster_by_content_id` | stand-in: null with a warning |
| `type` | yes |
| `unixtimestamp` | yes |

## Tests

| Test | HubLocal |
|---|---|
| `boolean` | yes |
| `containing` | yes |
| `containingall` | yes |
| `defined` | yes |
| `divisibleby` | yes |
| `equalto` | yes |
| `even` | yes |
| `float` | yes |
| `integer` | yes |
| `iterable` | yes |
| `lower` | yes |
| `mapping` | yes |
| `none` | yes |
| `number` | yes |
| `odd` | yes |
| `sameas` | yes |
| `sequence` | yes |
| `string` | yes |
| `string_containing` | yes |
| `string_startingwith` | yes |
| `truthy` | yes |
| `undefined` | yes |
| `upper` | yes |
| `within` | yes |
