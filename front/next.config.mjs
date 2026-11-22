/** @type {import('next').NextConfig} */
const MVC_ORIGIN = process.env.MVC_ORIGIN || "http://localhost:8000"

const nextConfig = {
  typescript: {
    ignoreBuildErrors: true,
  },
  images: {
    unoptimized: true,
  },
  // 블로그 HTML 은 방문자별로 다르지 않다(로그인 상태는 클라이언트에서 그린다). Next 는 동적 렌더 페이지에
  // `private, no-store` 를 붙이므로 직접 지정해야 CDN 이 잡는다. 글 목록·본문 API 는 쿠키로 응답이 달라질 수 있어 제외.
  async headers() {
    const cacheable = [{ key: "Cache-Control", value: "public, s-maxage=60, stale-while-revalidate=600" }]
    return [
      { source: "/blog", headers: cacheable },
      { source: "/blog/:postId(\\d+)", headers: cacheable },
    ]
  },
  async rewrites() {
    return [
      // blog + auth + schedule -> app-mvc (Tomcat/JPA)
      { source: "/api/auth/:path*", destination: `${MVC_ORIGIN}/api/auth/:path*` },
      { source: "/api/back/:path*", destination: `${MVC_ORIGIN}/api/back/:path*` },
    ]
  },
}

export default nextConfig
