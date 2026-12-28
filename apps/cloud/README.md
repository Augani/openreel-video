# OpenReel Cloud API

Cloudflare Worker API for OpenReel template storage and sharing.

## Connecting the editor

The public editor saves project templates on the device while the hosted
API is unavailable. Media shares still use the dedicated Pages route.
For collaboration, enter the address of a server you trust in the
Collaborate dialog. Invites from the desktop app open in the browser
and include the selected server in the URL fragment.

To configure templates and collaboration for a self-hosted editor, set
`VITE_OPENREEL_CLOUD_URL` to the server origin before building the
renderer. Use a complete origin such as `https://cloud.example.org`
without a path, credentials or query string. This value is visible in
the renderer. Keep secrets out of it. Development builds use
`http://localhost:8787` by default. An empty value disables the default
cloud server.

Desktop crash uploads are separate. They are off by default. An operator
can set `OPENREEL_CRASH_ENDPOINT` in the app's launch environment to opt
in to a trusted collector. Reports may include stack traces and file paths.

The editor's Warp Stabilizer runs locally. Hosts using the older
`getVidstabEngine()` integration can serve their own ESM builds of
`ffmpeg-core.js` and `ffmpeg-core.wasm` under `/ffmpeg-vidstab/st/` and
`/ffmpeg-vidstab/mt/` on the editor origin. The multithreaded build also
needs `ffmpeg-core.worker.js` in the same directory.

## Features

- **Template Storage**: Upload and store templates in Cloudflare R2
- **Template Listing**: Browse all available templates
- **Template Download**: Download individual templates
- **Template Deletion**: Delete custom templates (built-ins protected)

## Setup

### 1. Create R2 Bucket

```bash
cd apps/cloud
npx wrangler r2 bucket create openreel-templates
```

### 2. Choose how clients reach the Worker

The checked-in configuration uses the `SHARE_SERVICE` binding from the
[Pages editor](../web/wrangler.toml). Media shares can use this binding
without a public API hostname. Automatic workers.dev and preview URLs
are disabled.

If you operate a public API, configure a [route or custom domain](https://developers.cloudflare.com/workers/configuration/routing/)
you control. Set `VITE_OPENREEL_CLOUD_URL` to its origin when building
your editor. Review the [browser origins](src/collab/origin.ts) and any
[R2 CORS rules](../../infra/cloudflare/openreel-r2-cors.json) separately.

### 3. Deploy the Worker

```bash
npm run deploy
```

## API Endpoints

### GET `/`
Get API information and available endpoints.

**Response:**
```json
{
  "name": "OpenReel Cloud API",
  "version": "1.0.0",
  "endpoints": {
    "templates": {
      "list": "GET /templates",
      "get": "GET /templates/:id",
      "upload": "POST /templates",
      "delete": "DELETE /templates/:id"
    }
  }
}
```

### GET `/templates`
List all templates.

**Query Parameters:**
- `cursor` (optional): Pagination cursor

**Response:**
```json
{
  "templates": [
    {
      "id": "template-123",
      "name": "My Template",
      "category": "youtube",
      "description": "A cool template",
      "thumbnailUrl": null,
      "placeholderCount": 2,
      "duration": 30,
      "createdAt": 1234567890,
      "tags": ["intro", "animated"],
      "author": "username"
    }
  ],
  "cursor": "next-page-token",
  "truncated": false
}
```

### GET `/templates/:id`
Get a specific template by ID.

**Response:**
```json
{
  "id": "template-123",
  "name": "My Template",
  "description": "A cool template",
  "category": "youtube",
  "settings": {
    "width": 1920,
    "height": 1080,
    "frameRate": 30
  },
  "timeline": {
    "tracks": [...],
    "graphics": {...}
  },
  "placeholders": [...]
}
```

### POST `/templates`
Upload a new template.

**Request Body:**
```json
{
  "id": "template-123",
  "name": "My Template",
  "description": "Description",
  "category": "youtube",
  "timeline": {...},
  "placeholders": [...],
  "tags": ["intro"],
  "author": "username"
}
```

**Response:**
```json
{
  "success": true,
  "id": "template-123",
  "message": "Template uploaded successfully"
}
```

### DELETE `/templates/:id`
Delete a template.

**Response:**
```json
{
  "success": true,
  "message": "Template deleted successfully"
}
```

### GET `/health`
Health check endpoint.

**Response:**
```json
{
  "status": "healthy",
  "timestamp": 1234567890
}
```

## R2 Configuration

The worker uses Cloudflare R2 for storage with the following configuration:

- **Bucket Name**: `openreel-templates`
- **Binding**: `TEMPLATES_BUCKET`
- **Access**: Via Cloudflare Workers R2 API (no direct S3 access needed)

## CORS

Review [the origin allowlist](src/collab/origin.ts) before deployment.
Include the origins of the editors you operate. The editor's cloud URL
setting only selects the destination and cannot change the worker's
origin policy.

## Local Development

```bash
npm run dev
```

The worker will be available at `http://localhost:8787`

## Environment Variables

Set in `wrangler.jsonc`:
- `ENVIRONMENT`: `production` or `development`

## Security Notes

- Built-in templates (IDs starting with `builtin-`) cannot be deleted
- Template IDs must be unique
- All uploads are validated for required fields (id, name, timeline)
- Review the local development origins and hosted editor origins before publishing.
