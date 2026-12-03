/** The package version: the build writes it in (scripts/build.mjs); '0.0.0-dev' when the source runs as is. */
export const VERSION = typeof __FAC_VERSION__ !== 'undefined' ? __FAC_VERSION__ : '0.0.0-dev';
