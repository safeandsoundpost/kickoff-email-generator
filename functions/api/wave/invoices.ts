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
