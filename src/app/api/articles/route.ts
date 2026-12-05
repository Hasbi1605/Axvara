import { NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { queryAll, queryFirst, execRun } from "@/lib/db";
import { requireAdmin } from "@/lib/auth";
import { readJsonBody } from "@/lib/http-body";
import { ARTICLE_STATUSES, articleInputSchema, excerptFromMarkdown, httpsSourceUrlSchema, isSafeMarkdown, normalizeArticle, publicArticle, slugify } from "@/lib/articles";

export const runtime = "edge";
export const dynamic = "force-dynamic";

async function uniqueSlug(title: string) { const base=slugify(title); let slug=base, n=2; while(await queryFirst("SELECT id FROM articles WHERE slug=?",slug)) slug=`${base}-${n++}`; return slug; }
export async function GET(req: NextRequest) {
  const url=new URL(req.url), all=url.searchParams.get("all")==="1", admin=all?await requireAdmin(req).catch(()=>null):null;
  if(all&&!admin)return NextResponse.json({error:"Unauthorized untuk melihat draft"},{status:401}); const q=url.searchParams.get("q")?.trim().toLowerCase(), status=url.searchParams.get("status");
  let articles=(await queryAll("SELECT * FROM articles ORDER BY updated_at DESC, id DESC")).map(normalizeArticle); if(!admin)articles=articles.filter(a=>a.status==="published"); if(status)articles=articles.filter(a=>a.status===status); if(q)articles=articles.filter(a=>`${a.title} ${a.slug} ${a.excerpt}`.toLowerCase().includes(q));
  return NextResponse.json({articles:admin?articles:articles.map(a=>publicArticle(a))},{headers:{"Cache-Control":admin?"private, no-store":"public, max-age=60, s-maxage=60"}});
}
export async function POST(req: NextRequest) {
  const admin=await requireAdmin(req);if(!admin)return NextResponse.json({error:"Unauthorized"},{status:401});
  // A 50,000-code-unit article plus source URLs can exceed 128 KB on the wire.
  const bounded = await readJsonBody(req, 512_000);
  if (!bounded.ok && bounded.response.status === 413) return bounded.response;
  const parsed=articleInputSchema.safeParse(bounded.ok ? bounded.data : null);if(!parsed.success)return NextResponse.json({error:parsed.error.issues[0]?.message??"Validasi gagal"},{status:400});const d=parsed.data;
  if(!isSafeMarkdown(d.content))return NextResponse.json({error:"HTML/script dan URL tidak aman tidak diizinkan"},{status:400});
  if(d.cover_url&&!d.cover_url.startsWith("/r2/articles/covers/"))return NextResponse.json({error:"Cover harus berasal dari uploader artikel AXVARA"},{status:400});
  const status=d.status??"draft",now=new Date().toISOString();
  if(status==="scheduled"&&(!d.scheduled_at||Date.parse(d.scheduled_at)<=Date.now()))return NextResponse.json({error:"Jadwal publish harus berupa waktu di masa depan"},{status:400});
  const r=await execRun("INSERT INTO articles (slug,title,excerpt,cover_url,content,is_published,published_at,status,author_type,author_name,source_urls,scheduled_at,reviewed_at,reviewed_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",await uniqueSlug(d.title),d.title,excerptFromMarkdown(d.content),d.cover_url??null,d.content,status==="published"?1:0,status==="published"?now:null,status,"admin",admin.email,JSON.stringify(d.source_urls),status==="scheduled"?d.scheduled_at??null:null,status==="published"?now:null,status==="published"?admin.email:null,now,now);return NextResponse.json({id:r.lastInsertRowid,status},{status:201});
}

const adminPatchSchema=z.object({title:z.string().trim().min(6).max(140).optional(),content:z.string().trim().min(50).max(50_000).optional(),cover_url:z.string().trim().max(600).nullable().optional(),source_urls:z.array(httpsSourceUrlSchema).max(20).optional(),status:z.enum(ARTICLE_STATUSES).optional(),scheduled_at:z.string().datetime().nullable().optional()}).strict();
export async function PUT(req:NextRequest){const admin=await requireAdmin(req);if(!admin)return NextResponse.json({error:"Unauthorized"},{status:401});const id=new URL(req.url).searchParams.get("id");if(!id)return NextResponse.json({error:"id diperlukan"},{status:400});
  const bounded = await readJsonBody(req, 512_000);
  if (!bounded.ok && bounded.response.status === 413) return bounded.response;
  const parsed=adminPatchSchema.safeParse(bounded.ok ? bounded.data : null);if(!parsed.success)return NextResponse.json({error:parsed.error.issues[0]?.message??"Validasi gagal"},{status:400});const existing=await queryFirst("SELECT * FROM articles WHERE id=?",id);if(!existing)return NextResponse.json({error:"not found"},{status:404});const d=parsed.data;if(d.content&&!isSafeMarkdown(d.content))return NextResponse.json({error:"Markdown tidak aman"},{status:400});if(d.cover_url&&!d.cover_url.startsWith("/r2/articles/covers/"))return NextResponse.json({error:"Cover harus berasal dari uploader artikel AXVARA"},{status:400});const current=normalizeArticle(existing),status=d.status??current.status,scheduled=d.scheduled_at??(existing.scheduled_at?String(existing.scheduled_at):null);if(status==="scheduled"&&(!scheduled||Date.parse(scheduled)<=Date.now()))return NextResponse.json({error:"Jadwal publish harus di masa depan"},{status:400});const fields:string[]=[],values:unknown[]=[];const set=(column:string,value:unknown)=>{fields.push(`${column}=?`);values.push(value)};if(d.title!==undefined)set("title",d.title);if(d.cover_url!==undefined)set("cover_url",d.cover_url);if(d.content!==undefined){set("content",d.content);set("excerpt",excerptFromMarkdown(d.content))}if(d.source_urls!==undefined)set("source_urls",JSON.stringify(d.source_urls));if(d.status!==undefined){set("status",status);set("is_published",status==="published"?1:0);set("published_at",status==="published"?(existing.published_at??new Date().toISOString()):null);set("scheduled_at",status==="scheduled"?scheduled:null);if(status==="published"){set("reviewed_at",new Date().toISOString());set("reviewed_by",admin.email)}}else if(d.scheduled_at!==undefined)set("scheduled_at",d.scheduled_at);if(!fields.length)return NextResponse.json({ok:true});fields.push("updated_at=datetime('now')");values.push(id);await execRun(`UPDATE articles SET ${fields.join(",")} WHERE id=?`,...values);return NextResponse.json({ok:true});}
export async function DELETE(req:NextRequest){if(!await requireAdmin(req))return NextResponse.json({error:"Unauthorized"},{status:401});const id=new URL(req.url).searchParams.get("id");if(!id)return NextResponse.json({error:"id diperlukan"},{status:400});const result=await execRun("DELETE FROM articles WHERE id=?",id);return result.changes?NextResponse.json({ok:true}):NextResponse.json({error:"not found"},{status:404});}
