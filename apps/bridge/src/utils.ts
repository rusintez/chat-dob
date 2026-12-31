export const decodeBase64 = (value: string): Uint8Array => {
  return Uint8Array.from(atob(value), (char) => char.charCodeAt(0));
};

export const createSvgResponse = (svg: string): Response => {
  return new Response(svg, {
    headers: {
      "content-type": "image/svg+xml; charset=utf-8",
      "cache-control": "no-store",
    },
  });
};
