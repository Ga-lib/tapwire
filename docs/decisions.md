# Design decisions

| Decision | Reason |
| --- | --- |
| One Durable Object per webhook URL | Settings, storage, live connections and retries for a URL sit in one place, so there are no races between them and no shared database on the receiving path. |
| Pages for the app, a separate Worker for the engine | Pages builds from GitHub and serves the interface for free, but cannot hold Durable Objects, schedules or rate limiters. |
| Workspace keys instead of accounts | Nothing personal is stored and a visitor can start in one click. The cost is that a lost key cannot be recovered. |
| Replies limited to JSON and plain text | A webhook URL must not become a place to host web pages. |
| Redirects are never followed | A redirect could lead to an address that the URL guard refuses. |
| A monitor goes down on the second failure in a row | One failed check is often a blip, and alerts that are often wrong get ignored. |
| Checks stored in a table without a rowid | Each check costs one database write instead of two, which matters on a daily write allowance. |
