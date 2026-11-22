"use client"

import { useParams } from "next/navigation"
import PostDetail from "@/components/post-detail"

export default function PostPage() {
  const params = useParams<{ postId: string }>()

  return <PostDetail postId={Number(params.postId)} />
}
