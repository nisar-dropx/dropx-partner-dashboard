import { Smartphone, ArrowUpRight } from "lucide-react";
import { playListing } from "@/lib/one-access";

export function OneAndroidGate({ action }: { action: "install" | "update" }) {
  const update = action === "update";
  return (
    <main style={{minHeight:"100dvh",display:"grid",placeItems:"center",background:"#f5f6fa",padding:"24px 18px",color:"#19233c"}}>
      <section style={{maxWidth:378,width:"100%",background:"white",border:"1px solid #e6e8f0",borderRadius:20,padding:26,boxShadow:"0 8px 32px #1c234410"}}>
        <div style={{display:"flex",gap:9,alignItems:"center",fontSize:16,fontWeight:750}}>
          <Smartphone color="#d74416" size={23}/>DropX One
        </div>
        <h1 style={{fontSize:25,lineHeight:1.2,letterSpacing:"-.7px",margin:"24px 0 10px"}}>{update ? "Update to continue" : "Open the Android app"}</h1>
        <p style={{fontSize:15,lineHeight:1.5,color:"#505d78",margin:"0 0 22px"}}>{update
          ? "Update DropX One in Google Play, then reopen the app to continue your shift."
          : "On Android, use DropX One for attendance and your workspace. Install it from Google Play or tap Open if it’s already installed."}</p>
        <a href={playListing} style={{display:"flex",justifyContent:"center",alignItems:"center",gap:8,padding:"14px 8px",borderRadius:10,background:"#bf390d",color:"white",fontWeight:650,textDecoration:"none",fontSize:15}}>
          {update ? "Update on Google Play" : "Install from Google Play"}<ArrowUpRight size={17}/>
        </a>
        <div style={{display:"flex",gap:18,marginTop:19,fontSize:13}}>
          <a href="/privacy-policy">Privacy policy</a><a href="/account-deletion">Account deletion</a>
        </div>
      </section>
    </main>
  );
}
