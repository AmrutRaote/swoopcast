# Share server

Hosts videos shared from Swoopcast. Videos upload straight from the desktop app to your storage bucket, so they never pass through this server and it can run on a free tier.

## Set up

1. Create a bucket on any S3-compatible service, such as Cloudflare R2, AWS S3 or Backblaze B2. Keep it private.
2. Create an access key that can read, write and delete objects in that bucket only.
3. Copy `.env.example` to `.env.local` and fill it in.
4. Run `npm install`, then `npm run build` and `npm start`. Or deploy the folder to Vercel or any Node.js host with the same environment variables.
5. In Swoopcast, open Settings and enter the server address and the access token.

Add a rule to the bucket that removes incomplete multipart uploads after one day. It clears up after uploads that were abandoned partway.

## API

Every route needs `Authorization: Bearer <UPLOAD_TOKEN>`.

| Route | Does |
| --- | --- |
| `POST /api/videos` | Starts an upload and returns signed part URLs |
| `POST /api/videos/:id/complete` | Finishes it. Safe to call twice |
| `DELETE /api/videos/:id` | Deletes the video and its page |

Watch pages are at `/v/:id`. Ids are 128 random bits and pages are marked `noindex`, but anyone who has a link can watch.
