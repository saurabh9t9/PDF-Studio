export default [
  {
    files: ['src.js', 'src/**/*.js', 'vite.config.js'],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: 'module',
      globals: {
        window: 'readonly',
        document: 'readonly',
        navigator: 'readonly',
        console: 'readonly',
        setTimeout: 'readonly',
        clearTimeout: 'readonly',
        setInterval: 'readonly',
        clearInterval: 'readonly',
        requestAnimationFrame: 'readonly',
        cancelAnimationFrame: 'readonly',
        fetch: 'readonly',
        URL: 'readonly',
        Blob: 'readonly',
        FileReader: 'readonly',
        Image: 'readonly',
        DOMParser: 'readonly',
        Element: 'readonly',
        HTMLElement: 'readonly',
        IntersectionObserver: 'readonly',
        ResizeObserver: 'readonly',
        createImageBitmap: 'readonly',
        indexedDB: 'readonly',
        crypto: 'readonly',
        getComputedStyle: 'readonly',
        Uint8Array: 'readonly',
        Uint8ClampedArray: 'readonly',
        ArrayBuffer: 'readonly',
        File: 'readonly',
        TextDecoder: 'readonly',
        localStorage: 'readonly',
        Map: 'readonly',
        Set: 'readonly',
        Promise: 'readonly'
      }
    },
    rules: {
      'no-undef': 'error',
      'no-unused-vars': ['warn', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
      'no-dupe-keys': 'error',
      'no-duplicate-case': 'error',
      'no-unreachable': 'error',
      'no-constant-condition': ['warn', { checkLoops: false }],
      'eqeqeq': ['warn', 'smart']
    }
  }
];
