# Vendored cubejs

`cube.js`, `solve.js`, and `LICENSE` are unmodified files from
[ldez/cubejs](https://github.com/ldez/cubejs), revision
`678bde034370bb14d095877bc0aaabe9dc52330f` (cubejs 1.3.2), MIT licensed.

They are served from this site, not loaded from a third-party CDN. No runtime
npm dependencies or backend are required. The solver builds its lookup tables
inside a web worker on the phone. They are currently retained for the life of
that worker only; offline service-worker/table caching is not implemented yet.

The original CUBOTino files retain their original authorship and licensing
status; this vendor license applies only to cubejs.
