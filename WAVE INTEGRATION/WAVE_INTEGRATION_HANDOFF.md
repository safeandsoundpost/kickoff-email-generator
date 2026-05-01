# Wave Invoice Dropdown — Implementation Handoff

## Goal

Add a dropdown to the kickoff email generator that lists recent Wave invoices for **Safe & Sound Post**. Selecting an invoice inserts its shareable link (and optionally customer name + amount) into the email being composed, replacing the current manual copy/paste workflow.

## Architecture

```
Browser UI (kickoff generator)
   ↓ GET /api/wave/invoices
Cloudflare Pages Function
   ↓ POST https://gql.waveapps.com/graphql/public
   ↓ Authorization: Bearer ${WAVE_FULL_ACCESS_TOKEN}
Wave GraphQL API
```

**The token must never reach the browser.** All Wave calls go through the Pages Function.

## Environment

Already configured as Cloudflare Pages secrets (production environment):

| Name | Purpose |
|---|---|
| `WAVE_FULL_ACCESS_TOKEN` | Bearer token for Wave GraphQL API |
| `WAVE_BUSINESS_ID` | Encoded ID for Safe & Sound Post business |

For local dev, create `.dev.vars` in the project root (gitignored) with the same two keys:

```
WAVE_FULL_ACCESS_TOKEN=...
WAVE_BUSINESS_ID=...
```

## Wave API basics

- **Endpoint:** `https://gql.waveapps.com/graphql/public`
- **Method:** POST, JSON body
- **Required headers:**
  - `Authorization: Bearer <token>`
  - `Content-Type: application/json`
  - `x-apollo-operation-name: <any-string>` (CSRF guard — must be present and non-empty)

## File 1: Pages Function

Create `functions/api/wave/invoices.ts`:

```ts
interface Env {
  WAVE_FULL_ACCESS_TOKEN: string;
  WAVE_BUSINESS_ID: string;
}

const QUERY = `
  query RecentInvoices($businessId: ID!, $page: Int!, $pageSize: Int!) {
    business(id: $businessId) {
      invoices(page: $page, pageSize: $pageSize, sort: [CREATED_AT_DESC]) {
        pageInfo { currentPage totalPages totalCount }
        edges {
          node {
            id
            invoiceNumber
            title
            status
            createdAt
            invoiceDate
            dueDate
            amountDue { value currency { code } }
            total { value currency { code } }
            customer { id name email }
            viewUrl
            pdfUrl
          }
        }
      }
    }
  }
`;

export const onRequestGet: PagesFunction<Env> = async ({ request, env }) => {
  const url = new URL(request.url);
  const page = Number(url.searchParams.get("page") ?? "1");
  const pageSize = Math.min(Number(url.searchParams.get("pageSize") ?? "25"), 100);

  const res = await fetch("https://gql.waveapps.com/graphql/public", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${env.WAVE_FULL_ACCESS_TOKEN}`,
      "Content-Type": "application/json",
      "x-apollo-operation-name": "RecentInvoices",
    },
    body: JSON.stringify({
      query: QUERY,
      variables: { businessId: env.WAVE_BUSINESS_ID, page, pageSize },
    }),
  });

  if (!res.ok) {
    return new Response(
      JSON.stringify({ error: "wave_upstream_error", status: res.status }),
      { status: 502, headers: { "content-type": "application/json" } }
    );
  }

  const json = (await res.json()) as any;
  if (json.errors) {
    return new Response(
      JSON.stringify({ error: "wave_graphql_error", details: json.errors }),
      { status: 502, headers: { "content-type": "application/json" } }
    );
  }

  const invoices = (json.data?.business?.invoices?.edges ?? []).map(
    (e: any) => e.node
  );

  return new Response(JSON.stringify({ invoices }), {
    headers: {
      "content-type": "application/json",
      "cache-control": "private, max-age=60",
    },
  });
};
```

## File 2: Frontend dropdown component

Pattern depends on the framework — pick the matching one. Behavior is the same: fetch on mount, render select, fire callback with full invoice object on change.

### React / Next.js / Vite

```tsx
import { useEffect, useState } from "react";

interface Invoice {
  id: string;
  invoiceNumber: string;
  status: string;
  createdAt: string;
  customer: { name: string } | null;
  total: { value: string; currency: { code: string } };
  viewUrl: string;
}

export function InvoiceDropdown({
  onSelect,
}: {
  onSelect: (i: Invoice) => void;
}) {
  const [invoices, setInvoices] = useState<Invoice[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/wave/invoices?pageSize=50")
      .then((r) => (r.ok ? r.json() : Promise.reject(r.statusText)))
      .then((data) => setInvoices(data.invoices))
      .catch((e) => setError(String(e)))
      .finally(() => setLoading(false));
  }, []);

  if (loading) return <span>Loading invoices…</span>;
  if (error) return <span>Couldn't load invoices: {error}</span>;

  return (
    <select
      onChange={(e) => {
        const inv = invoices.find((i) => i.id === e.target.value);
        if (inv) onSelect(inv);
      }}
      defaultValue=""
    >
      <option value="" disabled>
        Select a Wave invoice…
      </option>
      {invoices.map((i) => (
        <option key={i.id} value={i.id}>
          #{i.invoiceNumber} — {i.customer?.name ?? "(no customer)"} —{" "}
          {i.total.currency.code} {i.total.value} —{" "}
          {new Date(i.createdAt).toLocaleDateString()}
        </option>
      ))}
    </select>
  );
}
```

### Vanilla JS

```html
<select id="invoice-picker">
  <option value="" disabled selected>Loading invoices…</option>
</select>

<script type="module">
  const select = document.getElementById("invoice-picker");
  const res = await fetch("/api/wave/invoices?pageSize=50");
  const { invoices } = await res.json();

  select.innerHTML =
    '<option value="" disabled selected>Select a Wave invoice…</option>' +
    invoices
      .map((i) => {
        const date = new Date(i.createdAt).toLocaleDateString();
        const customer = i.customer?.name ?? "(no customer)";
        return `<option value="${i.id}" data-url="${i.viewUrl}">
          #${i.invoiceNumber} — ${customer} — ${i.total.currency.code} ${i.total.value} — ${date}
        </option>`;
      })
      .join("");

  select.addEventListener("change", (e) => {
    const opt = e.target.selectedOptions[0];
    const invoice = invoices.find((i) => i.id === opt.value);
    window.dispatchEvent(
      new CustomEvent("invoice-selected", { detail: invoice })
    );
  });
</script>
```

## Wiring into the email generator

Wherever the email body is composed, listen for the selection and inject the link:

```ts
function onInvoiceSelected(invoice: Invoice) {
  const snippet = `Your invoice: ${invoice.viewUrl}`;
  emailBodyRef.current.value += `\n\n${snippet}`;
}
```

Adapt to whatever editor is in use (Quill, TipTap, contenteditable, plain textarea, etc.).

## Filtering ideas (optional)

The Pages Function can take query params to filter further:

- `?status=SAVED,SENT,VIEWED` — exclude drafts and paid invoices
- `?customerId=...` — pre-filter to a specific customer
- `?search=...` — Wave supports a `search` arg on `invoices(...)`

Drop these into the GraphQL `variables` and pass them through from the URL.

## Caching

The function sends `cache-control: private, max-age=60`. The browser will reuse the response for 60s, so reopening the dropdown is instant. Increase to `300` if more aggressive caching is acceptable. **Do not** persist invoices to a database — Wave's API ToU prohibits permanent caches of returned content.

## Testing checklist

- [ ] `wrangler pages dev` starts and `/api/wave/invoices` returns real invoice JSON
- [ ] Dropdown renders with `#NNN — Customer — Total — Date` format
- [ ] Selecting an option inserts the `viewUrl` into the email body
- [ ] Deployed preview build still works (preview-env secrets set if used)
- [ ] Production deploy works against `kickoff.safeandsoundpost.com`
- [ ] Network tab confirms the token is **never** present in any browser-side request

## Security notes

- Full Access Token is **business-scoped** (Safe & Sound Post only) — cannot access Personal business
- Token lives only in Cloudflare env, never in client bundle
- API responses go directly to the user's browser — no server-side persistence
- If the kickoff generator is ever opened to multi-user, this design must be revisited (token would be acting on behalf of the wrong user)

## Reference

- Wave docs: https://developer.waveapps.com/hc/en-us
- API endpoint: `https://gql.waveapps.com/graphql/public`
- Schema reference: https://developer.waveapps.com/hc/en-us/articles/360019968212-API-Reference
- API ToU summary: server-side token, no permanent cache, single-user (you), privacy/terms pages on the deployed site
