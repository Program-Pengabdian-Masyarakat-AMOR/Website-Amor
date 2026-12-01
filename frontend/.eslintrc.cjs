module.exports = {
  root: true,
  env: { browser: true, es2021: true, node: true },
  extends: [
    'eslint:recommended',
    'plugin:react/recommended',
    'plugin:react/jsx-runtime',
    'plugin:react-hooks/recommended',
  ],
  // dist-release = folder build rilis pada DEPLOYMENT.md; sudah di-gitignore,
  // tetapi ESLint tidak membaca .gitignore sehingga perlu dicantumkan di sini.
  ignorePatterns: ['dist', 'dist-release', '.eslintrc.cjs', 'public/mockServiceWorker.js'],
  parserOptions: { ecmaVersion: 'latest', sourceType: 'module' },
  settings: { react: { version: '18.2' } },
  plugins: ['react-refresh'],
  rules: {
    'react-refresh/only-export-components': [
      'warn',
      { allowConstantExport: true },
    ],
    'react/prop-types': 'off',
  },
};
