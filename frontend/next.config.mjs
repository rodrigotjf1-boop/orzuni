/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  // Só a imagem própria (frontend/Dockerfile) liga: com a saída "standalone", o "next start" do painel avisa que não serve.
  output: process.env.IMAGEM_PROPRIA === '1' ? 'standalone' : undefined,
};
export default nextConfig;
