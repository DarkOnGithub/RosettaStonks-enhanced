export interface Request {
  tabId: number;
  requestId: string;
  method: "GET" | "POST";
  url: string;
  documentUrl?: string;
  headers: Record<string, string>;
  body: string | null;
  timestamp: Date;
}

export function copyRequest(req: Request): Request {
  const headers: Record<string, string> = {};

  Object.entries(req.headers).forEach(
    ([name, value]) => (headers[name] = value),
  );

  return {
    ...req,
    headers,
  };
}
