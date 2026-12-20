const clidoc = require('@clidoc/docusaurus');

function codeTheme(dark) {
  return {
    plain: { color: dark ? '#faf9f5' : '#141413', backgroundColor: dark ? '#2c2b28' : '#f0eee6' },
    styles: [
      { types: ['comment', 'prolog'], style: { color: dark ? '#b0aea5' : '#68665f' } },
      { types: ['keyword', 'boolean', 'number'], style: { color: dark ? '#f19b7e' : '#993f24' } },
      { types: ['function', 'class-name', 'builtin'], style: { color: dark ? '#6a9bcc' : '#315f88' } },
      { types: ['string', 'attr-value'], style: { color: dark ? '#a4bb87' : '#4a6132' } },
    ],
  };
}

module.exports = {
  title: 'RattleScript',
  tagline: 'Static contract verification with JSDoc and RattleScript',
  url: 'https://bhouston.github.io',
  baseUrl: '/rattlescript/',
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: { format: 'md' },
  presets: [
    [
      'classic',
      {
        docs: { sidebarPath: './sidebars.js' },
        blog: false,
        theme: { customCss: './src/css/custom.css' },
      },
    ],
  ],
  plugins: [
    [
      'docusaurus-plugin-typedoc',
      {
        id: 'core',
        entryPoints: ['../core/src/index.ts'],
        tsconfig: '../core/tsconfig.json',
        out: 'docs/api/core',
        readme: 'none',
        entryFileName: 'index',
        sidebar: { autoConfiguration: false },
        disableSources: true,
        hidePageHeader: true,
        hideBreadcrumbs: true,
      },
    ],
    [clidoc, { input: 'rattlescript.json', outputDir: 'docs/cli', basePath: '/cli' }],
  ],
  themeConfig: {
    prism: { theme: codeTheme(false), darkTheme: codeTheme(true) },
    navbar: {
      title: 'RattleScript',
      items: [
        { to: '/docs', label: 'Get started' },
        { to: '/docs/jsdoc', label: 'JSDoc' },
        { to: '/docs/rts', label: '.rts' },
        { to: '/docs/api/core/', label: 'API' },
        { to: '/docs/cli', label: 'CLI' },
        { href: 'https://github.com/bhouston/rattlescript', label: 'GitHub', position: 'right' },
      ],
    },
    footer: { style: 'dark', copyright: 'RattleScript · MIT · Ben Houston' },
  },
};
