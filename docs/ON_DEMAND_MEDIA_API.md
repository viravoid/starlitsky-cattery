# On-demand media API (opt-in)

Legacy responses remain the default until the new miniapp has passed coverage
and device acceptance. New clients opt in with `view`:

| Endpoint | View | Media delivery |
| --- | --- | --- |
| `GET /cats?view=card` | list | One selected cover per cat, signed `card-v1` URL only |
| `GET /cats/home-preview` | list | At most six eligible kittens, one signed card URL each |
| `GET /cats/:id?view=manifest` | detail | Ordered gallery metadata, no image URLs |
| `GET /fixed-pages/:slug?view=manifest` | detail | Bound media metadata, no image URLs; document links retain legacy handling |
| `GET /community/posts?view=card` | list | At most nine signed card URLs per post |
| `GET /community/litter-filters` | filter | Public litter IDs and names without post bodies or media |
| `GET /community/posts/:id?view=manifest` | detail | Ordered gallery metadata, no image URLs |
| `GET /me/cats?view=card` | list | One signed cover per cat |
| `GET /me/cats/:id?view=manifest` | detail | Gallery metadata, timeline cards |

`POST /media/variants/access` accepts `{ "mediaIds": ["..."], "name":
"display-v1" }` (one to three IDs) and returns ordered status and short-lived
signed URLs for ready variants. `GET /media/:id/original-access` signs one
original for an explicit user action, with a maximum ten-minute expiry. Both
endpoints recheck current binding, owner visibility, asset state, and viewer
permissions on every call. They return `404` for inaccessible media. Missing
or failed variants return status without an original fallback. JSON responses
are `no-store`.

The client must request current and adjacent display images as it navigates,
and request one original only when the user opens or explicitly selects it.
The new views must not be enabled in production clients until Phase 1 is
deployed and the target assets have verified variant coverage. Signed URLs are
not persisted; expired URLs must be refreshed through the access endpoint.
