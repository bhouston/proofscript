const clidoc = require('@clidoc/docusaurus');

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
  plugins: [[clidoc, { input: 'rattlescript.json', outputDir: 'docs/cli', basePath: '/cli' }]],
  themeConfig: {
    navbar: {
      title: 'RattleScript',
      items: [
        { to: '/docs', label: 'Get started' },
        { to: '/docs/jsdoc', label: 'JSDoc' },
        { to: '/docs/rts', label: '.rts' },
        { to: '/docs/cli', label: 'CLI' },
        { href: 'https://github.com/bhouston/rattlescript', label: 'GitHub', position: 'right' },
      ],
    },
    footer: { style: 'dark', copyright: 'RattleScript · MIT · Ben Houston' },
  },
};
