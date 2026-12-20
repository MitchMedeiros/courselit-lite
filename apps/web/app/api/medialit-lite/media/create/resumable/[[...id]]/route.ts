// courselit-lite: the browser's tus uploads land here instead of on a
// MediaLit server. Fork-owned file; see FORK.md.
import { handleUploadRequest } from "medialit";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const handler = (request: Request) => handleUploadRequest(request);

export {
    handler as GET,
    handler as HEAD,
    handler as OPTIONS,
    handler as PATCH,
    handler as POST,
    handler as DELETE,
};
