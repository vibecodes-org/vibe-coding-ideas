import {
  protectedResourceResponse,
  resourceMetadataOptions,
} from "@/lib/mcp-resource-metadata";

export const dynamic = "force-dynamic";

export function GET(request: Request) {
  return protectedResourceResponse(request);
}

export function OPTIONS() {
  return resourceMetadataOptions();
}
