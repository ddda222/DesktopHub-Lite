// ESLint flat config：仅对 src/**/*.{ts,tsx} 启用 React Hooks 两条经典规则。
// 刻意不启用 @eslint/js 与 typescript-eslint 的推荐规则集，也不启用
// eslint-plugin-react-hooks v6+ 附带的 React Compiler 系列规则（purity、refs、
// set-state-in-effect 等），这里只借用 typescript-eslint 的解析器解析 TS/TSX。
import tseslint from 'typescript-eslint'
import reactHooks from 'eslint-plugin-react-hooks'

export default [
  {
    ignores: ['dist/**', 'node_modules/**', 'src-tauri/**', 'scripts/**', 'package/**'],
  },
  {
    files: ['src/**/*.{ts,tsx}'],
    languageOptions: {
      parser: tseslint.parser,
      ecmaVersion: 'latest',
      sourceType: 'module',
      parserOptions: {
        ecmaFeatures: { jsx: true },
      },
    },
    linterOptions: {
      reportUnusedDisableDirectives: 'warn',
    },
    plugins: {
      'react-hooks': reactHooks,
    },
    rules: {
      'react-hooks/rules-of-hooks': 'error',
      'react-hooks/exhaustive-deps': 'warn',
    },
  },
]
