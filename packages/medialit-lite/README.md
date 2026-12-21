# medialit-lite

A stand-in for the [MediaLit](https://github.com/codelitdev/medialit) SDK
that does the work inside the CourseLit web app: uploads stream straight to
S3, and media records live in CourseLit's own MongoDB. It replaces the MediaLit
API, its worker and its Postgres, which together took about 215 MB at idle.

`apps/web/package.json` aliases the `medialit` dependency to this package, so
CourseLit's own code keeps calling `new MediaLit(...)` unchanged. The only
other fork file is the upload route at
`apps/web/app/api/medialit-lite/media/create/resumable/[[...id]]/route.ts`.

## What it does

| SDK call                                 | Behaviour here                                                                                              |
| ---------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `getSignature({ group })`                | Stores a random upload signature, valid for `SIGNATURE_VALIDITY_MINUTES` (60)                               |
| `endpoint`                               | `/api/medialit-lite`, a path on the app itself, so uploads work on every tenant domain and behind any proxy |
| browser tus upload                       | `@tus/server` with `@tus/s3-store`, one 8 MB part in flight at a time; image thumbnails with `sharp`        |
| `get`                                    | Media record with a signed URL for private or unsealed files and a plain URL for sealed public ones         |
| `seal`                                   | Marks the upload permanent; public files move from `i/` in the private bucket to `p/` in the public bucket  |
| `delete`, `list`, `getCount`, `getStats` | Against the `medialite_media` collection and S3                                                             |
| `getSettings`, `updateSettings`          | Stored, but nothing reads them                                                                              |

Unsealed uploads older than `TEMP_MEDIA_EXPIRATION_HOURS` (24) and abandoned
partial uploads are removed hourly.

## What it leaves out

MediaLit's video processing: HLS streams, posters, captions and WebP copies.
CourseLit's media record has no field for any of them, so videos play as the
uploaded file. There are no per-user storage quotas or API keys, because only
the app itself calls it.

## Configuration

The variable names are MediaLit's, so an existing MediaLit setup carries over.

| Variable                                                                                   | Notes                                                                                    |
| ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------- |
| `CLOUD_BUCKET_NAME`                                                                        | Private bucket: unsealed uploads and private media                                       |
| `CLOUD_PUBLIC_BUCKET_NAME`                                                                 | Public bucket. Optional: without it, public files go under `p/` in the private bucket    |
| `CLOUD_REGION`                                                                             | Defaults to `us-east-1`                                                                  |
| `CLOUD_KEY`, `CLOUD_SECRET`                                                                | Optional. Without them the AWS SDK's default chain is used, such as an EC2 instance role |
| `CLOUD_ENDPOINT`                                                                           | Only for S3-compatible storage other than AWS                                            |
| `PATH_PREFIX`                                                                              | Folder for every key, for example `academy`                                              |
| `CDN_ENDPOINT`                                                                             | Base URL for public files, such as a CloudFront distribution                             |
| `ACCESS_PRIVATE_BUCKET_VIA_CLOUDFRONT`, `CLOUDFRONT_KEY_PAIR_ID`, `CLOUDFRONT_PRIVATE_KEY` | Sign private URLs with CloudFront instead of S3                                          |
| `CDN_MAX_AGE`                                                                              | Seconds a signed URL lasts, default 3600                                                 |
| `MAX_UPLOAD_SIZE`                                                                          | Bytes, default 2 GB                                                                      |

Object keys follow MediaLit's layout: `<prefix>/i/<mediaId>/main.<ext>` and
`<prefix>/p/<mediaId>/main.<ext>`, each with `thumb.webp` beside it.

The IAM policy needs `s3:GetObject`, `s3:PutObject`, `s3:DeleteObject`,
`s3:AbortMultipartUpload` and `s3:ListMultipartUploadParts` on both buckets,
and `s3:ListBucketMultipartUploads` on the private one. It also needs
`s3:ListBucket` on both, which can be limited to the `PATH_PREFIX` with an
`s3:prefix` condition: without it S3 answers a missing key with 403 instead of
404, and `@tus/s3-store` fails when it looks for a `.part` or `.info` object
that does not exist yet.

## Testing

`test/contract.test.mjs` drives the package the way CourseLit does, against a
real S3 API and MongoDB. With `DB_CONNECTION_STRING`, `CLOUD_ENDPOINT`,
`CLOUD_KEY`, `CLOUD_SECRET`, `CLOUD_BUCKET_NAME` and `CLOUD_PUBLIC_BUCKET_NAME`
set:

```sh
pnpm --filter medialit-lite build
NODE_ENV=test pnpm --filter medialit-lite test
```

When CourseLit bumps its `medialit` dependency, the merge conflicts on the
alias line in `apps/web/package.json`. That is on purpose: check the new SDK's
calls against `src/index.ts` before keeping the alias.
