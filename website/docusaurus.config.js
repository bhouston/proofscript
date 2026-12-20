const clidoc = require('@clidoc/docusaurus');

module.exports = {
  title: 'ProofScript',
  tagline: 'Static contract verification with JSDoc and PTS',
  url: 'https://bhouston.github.io',
  baseUrl: '/proofscript/',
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
  plugins: [[clidoc, { input: 'proofscript.json', outputDir: 'docs/cli', basePath: '/cli' }]],
  themeConfig: {
    navbar: {
      title: 'ProofScript',
      items: [
        { to: '/docs', label: 'Get started' },
        { to: '/docs/jsdoc', label: 'JSDoc' },
        { to: '/docs/pts', label: 'PTS' },
        { to: '/docs/cli', label: 'CLI' },
        { href: 'https://github.com/bhouston/proofscript', label: 'GitHub', position: 'right' },
      ],
    },
    footer: { style: 'dark', copyright: 'ProofScript · MIT · Ben Houston' },
  },
};
