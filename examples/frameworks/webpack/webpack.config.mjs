import path from 'node:path';

export default {
  mode: 'production',
  context: import.meta.dirname,
  entry: './src/index.tsx',
  output: {
    path: path.resolve(import.meta.dirname, 'dist'),
    filename: 'bundle.js',
    chunkFilename: '[name].js',
    assetModuleFilename: 'assets/[name][ext]',
    publicPath: '/dist/',
    clean: true,
  },
  resolve: {
    extensions: ['.tsx', '.ts', '.js'],
  },
  module: {
    rules: [
      {
        test: /\.tsx?$/,
        loader: 'swc-loader',
        options: {
          jsc: {
            parser: { syntax: 'typescript', tsx: true },
            transform: { react: { runtime: 'automatic' } },
          },
        },
      },
      {
        test: /\.css$/,
        use: ['style-loader', 'css-loader'],
      },
      {
        test: /\.wasm$/,
        type: 'asset/resource',
      },
    ],
  },
  // Monaco 0.58 can throw during module initialization in minified Webpack
  // production output when scope hoisting is enabled. Keep the tested build
  // un-concatenated; the fixture is a smoke app, not a size benchmark.
  optimization: { concatenateModules: false },
  performance: { hints: false },
  stats: 'errors-warnings',
};
