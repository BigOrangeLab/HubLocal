# Blogs

**HubL**ocal keeps blogs, posts, authors and tags in the same SQLite file as
HubDB and CRM data. The `blog_*` functions read them, and a template can render
as a blog listing or post page.

> **Checked on HubSpot.** The functions, the fields of posts, authors, tags
> and blogs, and how each prints were compared with a real blog in December
> 2026 (template previews). Listing pages (paging, tag, author, archive and
> `all` listings), post pages, post order and the default `limit` were
> compared with a live test blog of 15 posts (3 to a page). They match except
> where this page says otherwise. Report anything that renders differently on
> HubSpot.

## Loading posts

```console
hublocal blog pull --account <hs-account>       # every blog, post, author and tag (read-only)
hublocal blog pull --account <hs-account> --out blog.json
hublocal blog import blog.json [--replace]
hublocal blog list
```

`blog pull` reads HubSpot's CMS v3 blog APIs (the `content` scope). A snapshot
file holds four lists of API objects, with the API's field names:

```json
{
  "blogs":   [{ "id": "100", "name": "Field Notes", "slug": "notes", "postsPerListingPage": 10 }],
  "authors": [{ "id": "200", "displayName": "Ada Lovelace", "slug": "ada-lovelace" }],
  "tags":    [{ "id": "300", "name": "Engines", "slug": "engines" }],
  "posts":   [{ "id": "400", "contentGroupId": "100", "name": "The Analytical Engine",
                "slug": "notes/analytical-engine", "blogAuthorId": "200", "tagIds": [300],
                "postBody": "<p>...</p>", "publishDate": "2026-09-01T12:00:00Z", "state": "PUBLISHED" }]
}
```

Each list can also be an API response (`{"results": [...]}`). Every object
needs an `id`. `examples/blog/` has a complete one.

**When the blog API is closed to your key.** HubSpot may answer
`MISSING_SCOPES` for the blog APIs even when your key reads pages. A template
can still read the blog: on HubSpot, `|tojson` prints a post, author or tag
with the same fields as the snapshot. Upload a page template such as
`{% for p in blog_recent_posts("default", 200) %}{{ p|tojson|escape }}{% endfor %}`
(and the same for `blog_tags` and `blog_authors`), open its preview, decode
the HTML entities, and put the objects in a snapshot. `|escape` matters:
without it, HubSpot rewrites the HTML inside the posts' bodies. A post's blog
is its `parentBlog`.

Only published posts show: those whose `state` (or `currentState`) is
`PUBLISHED` and whose `publishDate` has passed. Drafts, scheduled and archived
posts are kept in the database but never rendered.

## Functions

`blog` is a blog's id, or `"default"`, which means the blog with the lowest id.

| Function | Returns |
|---|---|
| `blog_recent_posts(blog, limit)` | The newest posts (at most 200). Without a limit, 10. |
| `blog_recent_tag_posts(blog, tags, limit, logical_operator)` | The newest posts with any of these tags, or with all of them when `logical_operator` is `"AND"`. A tag is its slug or its name, in any case (`"email-marketing"`, `"Email Marketing"`); give one, a list, or several separated by commas. `blog_recent_topic_posts` is the old name. |
| `blog_recent_author_posts(blog, author_slug, limit)` | The author's newest posts. Unlike a tag, the slug must match exactly, case included. |
| `blog_popular_posts(blog, limit, tags, time_frame)` | Posts by their `views` field, highest first, then newest. HubSpot ranks by its page-view analytics, which a local copy doesn't have, so the order differs unless you set `views` in the snapshot; without any, **HubL**ocal warns. A `time_frame` is ignored, with a warning. |
| `blog_tags(blog, limit)` | The tags the blog's posts use, most used first. `blog_topics` is the old name. |
| `blog_authors(blog, limit)` | The authors with posts in the blog, by name. |
| `blog_total_post_count(blog)` | How many published posts the blog has. |
| `blog_by_id(id)` | The blog (the fields `parent_blog` has, below). |
| `blog_post_by_id(id)` | Any post with that id: published, draft or scheduled (as on HubSpot), with its own `state`. Nothing, with a warning, if there is none. |
| `content_by_id(id)`, `content_by_ids([...])` | Find posts the same way, and a blog's listing page by its `listingPageId` (see [content.md](content.md)). |
| `blog_all_posts_url(blog)` | `<blog URL>/all` |
| `blog_tag_url(blog, slug)` | `<blog URL>/tag/<slug>`. The slug can be in any case; a tag's name or a slug that doesn't exist gives `''`. |
| `blog_author_url(blog, slug)` | `<blog URL>/author/<slug>`, or `''` for a slug that doesn't exist. |
| `blog_post_archive_url(blog, year, month, day)` | `<blog URL>/archive/2026/09/01` (month and day are optional) |
| `blog_page_link(n)` | On a blog page, `<listing URL>/page/<n>` (`.../tag/news/page/2`), for any `n`, 1 included. Anywhere else, only `/page/<n>`. |

The blog's URL is its `absoluteUrl`, or the site's `domain` and the blog's
`slug`. A post's URL is its `url`, or the domain and its `slug`.

### A post

| Field | From |
|---|---|
| `id`, `name` (also `label`), `slug`, `absolute_url` (also `url`) | the post. `name` is the post's internal name, which can differ from its title |
| `title`, `html_title`, `page_title` | the post's title (`title`, else `htmlTitle`) |
| `post_body` | `postBody` |
| `post_summary` | `postSummary`, else the body up to `<!--more-->`, else the whole body |
| `post_list_content` | `postListContent`, else the summary without trailing whitespace |
| `featured_image`, `featured_image_alt_text`, `use_featured_image`, `post_list_summary_featured_image` | the post |
| `meta_description`, `language` | the post |
| `publish_date` (a date, printed in UTC), `created`, `updated` (milliseconds) | the post |
| `publish_date_local_time` | `publish_date` in the portal's time zone (`--timezone`) |
| `publish_date_localized` | Text: the date and time in the portal's zone and locale, medium style (`May 28, 2020, 6:56:35 AM`) |
| `blog_post_author` (also `blog_author`) | the author: `id`, `display_name` (also `name`, `label`), `full_name`, `slug`, `email`, `bio`, `avatar`, `website`, `twitter`, `facebook`, `linkedin`, `has_social_profiles`. Its `url` is empty, as on HubSpot; use `blog_author_url` |
| `author_name` | The post's old-style author name (`authorName`), empty for posts with a blog author |
| `topic_list` (also `tag_list`) | the tags: `id`, `name` (also `label`), `slug` |
| `parent_blog`, `content_group_id` | the blog: `id`, `name`, `public_title`, `html_title`, `description`, `slug`, `absolute_url`, `language`, `allow_comments` |

Printed whole, these are HubSpot's objects, not dicts: a post prints as
`BlogPost 400 The Analytical Engine` (its id and title), an author as its
display name, a tag as its name, and a blog as
`'Field Notes' blog (100) of hub id 123` (the hub id is `portalId` in `--site`).
A list of tags prints as `[Engines, Compilers]`.

## Blog pages

Render a template as one of a blog's pages with `--blog` and `--blog-path`
(or `"blogPage"` in `--site`):

```console
hublocal render templates/blog-listing.html --blog default
hublocal render templates/blog-listing.html --blog default --blog-path tag/engines
hublocal render templates/blog-post.html --blog default --blog-path analytical-engine
```

| Path | Page |
|---|---|
| (none) | The listing, page 1 |
| `page/2` | The listing, page 2 |
| `tag/<slug>`, `tag/<slug>/page/2` | A tag's listing. The slug can be in any case; the listing's links use the tag's own slug. |
| `author/<slug>`, `author/<slug>/page/2` | An author's listing |
| `archive/2026`, `archive/2026/09`, `archive/2026/09/01` | Every post from that year, month or day, on one page, in the portal's time zone (`--timezone`) |
| `all` | Every post, on one page |
| anything else | The post whose slug, after the blog's slug, is this (`analytical-engine` for `notes/analytical-engine`) |

A path that names nothing, a page past the last one, or `page/N` after an
archive is an error for `render` and a 404 in `serve`, as HubSpot shows its
404 page.

Posts go newest first. Posts published at the same moment go highest id
first.

Listing pages set:

| Variable | Value |
|---|---|
| `contents` | This page's posts. `contents.total_count` is the number of posts in the listing, and `contents.total_page_count` the number of pages. |
| `current_page_num` | This page's number; 0 on `all` and archives |
| `next_page_num` | The next (older) page's number; 0 on the last page, `all` and archives |
| `last_page_num` | The previous (newer) page's number; 0 on page 1, `all` and archives |
| `topic` | The tag's slug on a tag listing |
| `tag` | The same as `topic`: the tag's slug, not the tag object (`tag.name` is empty) |
| `blog_author` | The author on an author listing |
| `contents_topics` | The tags of the posts on this page, sorted by name; nothing on an empty listing |
| `simple_list_page` | true on `all` (false on archives) |
| `is_listing_view` | true |
| `group` | The blog |
| `content` | The blog's listing page (see below) |

A page holds the blog's `postsPerListingPage` posts, or 10. An empty listing
has `total_page_count` 0. On `all` and archives, `blog_page_link(n)` gives the
blog's own `/page/n`.

On a listing, `content` is the blog's listing page. It prints as
`BlogListingPage <id> <html_title>` (or the wrapped name when the title is
empty). Its `id` is the blog's `listingPageId` (the blog's own id if it has none). Its `name` is wrapped like a
post's, and is `listingPageName` from the blog's data, or else
"`<blog name>` listing page", which is what HubSpot calls the page it makes.
Its `html_title` is the blog's `htmlTitle`, then ` | <tag name>` or
` | <author name>`, then ` (<page>)` from page 2 on (not on `all` or
archives). `page_meta.name` is the blog's public title.
`builtin_body_classes` is `  hs-content-id-<listing page id> hs-blog-listing hs-blog-id-<blog id>`.

On a post page, `content` is the post, with `previous_post_name`,
`previous_post_slug`, `previous_post_featured_image` (and `_alt_text`) for the
newest post published before it, and `next_post_*` for the oldest post
published after it. A post published at the same moment is neither. The
newest post has no `next_post_*` on a live blog. A template preview on another
portal gave the blog's oldest post there instead; **HubL**ocal follows the live
blog.

On a post page, `content.name` (and `content.label`) and `content.post_body`
print inside HubSpot's editor wrapper, as on HubSpot:
`<span id="hs_cos_wrapper_name" class="hs_cos_wrapper hs_cos_wrapper_meta_field hs_cos_wrapper_type_text" ...>Title</span>`
(`hs_cos_wrapper_type_rich_text` for the body). So `<h1>{{ content.name }}</h1>`
holds a span. `content.post_list_content` is the same wrapped body.
`page_meta.name` and the posts from `blog_*` functions aren't wrapped.
`builtin_body_classes` is `  hs-content-id-<post id> hs-blog-post hs-blog-id-<blog id>`. `group` is the blog,
and `is_listing_view` is false. `page_meta` and `request` follow the post.
Fields in `--site`'s `content` are laid over the post.

### In `hublocal serve`

A route with `blog` serves the listing at its own path and every page under it:

```json
{
  "/notes": { "template": "templates/blog-listing.html", "postTemplate": "templates/blog-post.html", "blog": "default" }
}
```

`/notes/page/2` and `/notes/tag/engines` render `template`, and
`/notes/analytical-engine` renders `postTemplate` (or `template` without one,
for older themes that use one template with `is_listing_view`).
A path under the route that isn't one of the blog's pages falls through to
the other ways `serve` finds a page (a pulled page with `--pages`, a theme
file), and is a 404 that says why if nothing matches. A route that names a
blog that doesn't exist is a 404 at its own path too.

Put the route at the blog's own path (`/notes` for a blog whose slug is
`notes`): the URLs the blog builds (`absolute_url`, `blog_tag_url`, ...) use
the blog's slug, not the route. A route's posts come before theme templates of
the same name, as one URL can't be both on HubSpot.

## From a library

```ts
import { createHublEnvironment, SqliteBlog, importBlogJson } from 'hublocal';

const blog = new SqliteBlog('hublocal.sqlite');
const env = createHublEnvironment({
  root: './my-theme',
  providers: { blog },
  site: { domain: 'www.example.com', blogPage: { blog: 'default', path: 'tag/engines' } },
});
```

## Not covered yet

- Comments, subscriptions and the `blog_comments`/`blog_subscribe` tags
  (they render placeholders).
- Multi-language blog groups, and listing pages limited by membership or
  password.
- `contents_topics` on a post page: **HubL**ocal gives every tag the blog uses;
  not checked.
