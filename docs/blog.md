# Blogs

**HubL**ocal keeps blogs, posts, authors and tags in the same SQLite file as
HubDB and CRM data. The `blog_*` functions read them, and a template can render
as a blog listing or post page.

> **Not yet checked on a portal.** The test portal has no blog, so how these
> values print hasn't been compared with HubSpot's output (#34). The variable
> and field names follow HubSpot's documentation. Ids are numbers and
> `publish_date` is a date, as in a page's `content`. Report anything that
> renders differently on HubSpot.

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

Only published posts show: those whose `state` (or `currentState`) is
`PUBLISHED` and whose `publishDate` has passed. Drafts, scheduled and archived
posts are kept in the database but never rendered.

## Functions

`blog` is a blog's id, or `"default"`, which means the blog with the lowest id.

| Function | Returns |
|---|---|
| `blog_recent_posts(blog, limit)` | The newest posts (default 5, at most 200). |
| `blog_recent_tag_posts(blog, tag_slugs, limit, logical_operator)` | The newest posts with any of these tags (a slug, a list of slugs, or slugs separated by commas), or with all of them when `logical_operator` is `"AND"`. `blog_recent_topic_posts` is the old name. |
| `blog_recent_author_posts(blog, author_slug, limit)` | The author's newest posts. |
| `blog_popular_posts(blog, limit, tag_slugs, time_frame)` | Posts by their `views` field, highest first, then newest. HubSpot uses page views, which a local copy doesn't have: set `views` in the snapshot to choose the order. A `time_frame` is ignored, with a warning. |
| `blog_tags(blog, limit)` | The tags the blog's posts use, most used first. `blog_topics` is the old name. |
| `blog_authors(blog, limit)` | The authors with posts in the blog, by name. |
| `blog_total_post_count(blog)` | How many published posts the blog has. |
| `blog_by_id(id)` | The blog (the fields `parent_blog` has, below). |
| `blog_post_by_id(id)` | One published post, or nothing with a warning. |
| `blog_all_posts_url(blog)` | `<blog URL>/all` |
| `blog_tag_url(blog, slug)` | `<blog URL>/tag/<slug>` |
| `blog_author_url(blog, slug)` | `<blog URL>/author/<slug>` |
| `blog_post_archive_url(blog, year, month, day)` | `<blog URL>/archive/2026/09/01` (month and day are optional) |
| `blog_page_link(n)` | Page `n` of the listing being rendered (`.../tag/news/page/2`), or of the default blog. |

The blog's URL is its `absoluteUrl`, or the site's `domain` and the blog's
`slug`. A post's URL is its `url`, or the domain and its `slug`.

### A post

| Field | From |
|---|---|
| `id`, `name` (and `title`), `html_title`, `slug`, `absolute_url` | the post |
| `post_body` | `postBody` |
| `post_summary`, `post_list_content` | `postSummary`, else the body up to `<!--more-->`, else the whole body |
| `featured_image`, `featured_image_alt_text`, `use_featured_image`, `post_list_summary_featured_image` | the post |
| `meta_description`, `language` | the post |
| `publish_date` (a date), `created`, `updated` (milliseconds) | the post |
| `blog_post_author` (also `blog_author`), `author_name` | the author: `id`, `display_name`, `full_name`, `slug`, `email`, `bio`, `avatar`, `website`, `twitter`, `facebook`, `linkedin`, `has_social_profiles`, `url` |
| `topic_list` (also `tag_list`) | the tags: `id`, `name`, `slug` |
| `parent_blog`, `content_group_id` | the blog: `id`, `name`, `public_title`, `html_title`, `description`, `slug`, `absolute_url`, `language`, `allow_comments` |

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
| `tag/<slug>`, `tag/<slug>/page/2` | A tag's listing |
| `author/<slug>`, `author/<slug>/page/2` | An author's listing |
| `archive/2026`, `archive/2026/09`, `archive/2026/09/01` (each can take `/page/2`) | Posts from that year, month or day, in the portal's time zone (`--timezone`) |
| `all` | Every post, on one page |
| anything else | The post whose slug, after the blog's slug, is this (`analytical-engine` for `notes/analytical-engine`) |

A path that names nothing, or a page past the last one, is an error for
`render` and a 404 in `serve`, as HubSpot shows its 404 page.

Listing pages set:

| Variable | Value |
|---|---|
| `contents` | This page's posts. `contents.total_count` is the number of posts in the listing, and `contents.total_page_count` the number of pages. |
| `current_page_num` | This page's number |
| `next_page_num` | The next (older) page's number, or nothing on the last page |
| `last_page_num` | The previous (newer) page's number, or nothing on page 1 |
| `topic` | The tag's slug on a tag listing |
| `tag` | The tag on a tag listing (`name`, `slug`, `id`) |
| `blog_author` | The author on an author listing |
| `contents_topics` | Every tag the blog's posts use |
| `simple_list_page` | true on `all` |
| `is_listing_view` | true |
| `group` | The blog |

A page holds the blog's `postsPerListingPage` posts, or 10.

On a post page, `content` is the post, with `previous_post_name`,
`previous_post_slug`, `previous_post_featured_image` (and `_alt_text`) for the
next older post and `next_post_*` for the next newer one. `group` is the blog,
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
- `publish_date_localized`, multi-language blog groups, and listing pages
  limited by membership or password.
- HubSpot's blog body classes (`hs-blog-post`, `hs-blog-id-N`, ...):
  `builtin_body_classes` gives `hs-blog-page`.
- How each value prints on HubSpot (see the note at the top).
