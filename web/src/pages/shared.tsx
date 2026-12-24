import { useEffect, useState } from "react";
import type { z } from "zod";
import type * as S from "../../../src/api/schemas";
import { api, messageOf } from "../api";
import { bytes, moment } from "../format";
import { Link } from "../router";
import { Code, Headers } from "../ui";

type SharedRequest = z.infer<typeof S.Shared>;

export function Shared({ id }: { id: string }) {
  const [request, setRequest] = useState<SharedRequest | null>(null);
  const [problem, setProblem] = useState("");
  useEffect(() => {
    api<SharedRequest>("GET", `/shared/${encodeURIComponent(id)}`, undefined, null).then(setRequest, (e: unknown) => setProblem(messageOf(e)));
  }, [id]);
  if (problem) return <div className="page"><h1>Nothing to show</h1><p>{problem}</p><p><Link href="/">Go to the start page</Link></p></div>;
  if (!request) return <p className="quiet page" role="status">Loading…</p>;
  return (
    <div className="page narrow-wide">
      <h1 className="mono request-title">{request.method} {request.path}{request.query}</h1>
      <p className="quiet">Received {moment(request.at)}. {bytes(request.size)}{request.contentType && `, ${request.contentType}`}. This link works until {moment(request.expiresAt)}.</p>
      <h2>Body</h2>
      {request.encoding === "base64" && <p className="hint">This body is binary, so it is shown as base64.</p>}
      <Code text={request.body} empty="This request has no body." />
      <h2>Headers</h2>
      <Headers list={request.headers} />
    </div>
  );
}
