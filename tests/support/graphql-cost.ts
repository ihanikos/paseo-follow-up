/**
 * What GitHub charges for a GraphQL request, from its text: every connection counts one request per node above it, at
 * the most nodes each `first:`/`last:` allows (never what comes back), and the sum over 100 is the points, at least 1.
 * https://docs.github.com/graphql/overview/rate-limits-and-node-limits-for-the-graphql-api
 */
export function graphqlCost(query: string, variables: Record<string, unknown> = {}): number {
  const body = query.slice(query.indexOf("{", query.startsWith("query(") ? query.indexOf(")") : 0));
  const tokens = body.match(/"(?:[^"\\]|\\.)*"|\.\.\.|[A-Za-z_$][\w$]*|\d+|[{}()[\]:,!]/g) ?? [];
  let requests = 0;
  const above = [1]; let next = 1;
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i];
    if (t === "{") { above.push(next); continue; }
    if (t === "}") { above.pop(); next = above.at(-1)!; continue; }
    if (t !== "(") { next = above.at(-1)!; continue; }
    let depth = 1, limit = 0, ids = 0;
    for (i++; ; i++) {
      const a = tokens[i];
      if (a === "(") depth++;
      else if (a === ")" && !--depth) break;
      else if ((a === "first" || a === "last") && tokens[i + 1] === ":") limit = Number(tokens[i + 2]);
      else if (a === "ids" && tokens[i + 1] === ":") ids = (variables[tokens[i + 2]!.slice(1)] as unknown[]).length;
    }
    const nodes = above.at(-1)!;
    if (limit) { requests += nodes; next = nodes * limit; } else next = ids || nodes;
    // The `{` after the arguments opens this field's own selection.
    if (tokens[i + 1] === "{") { above.push(next); i++; }
  }
  return Math.max(1, Math.round(requests / 100));
}
