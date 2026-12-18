// Minimal ZIP (stored entries). Names/content are UTF-8; no compression is needed for small Markdown exports.
const bytes=new TextEncoder();
const table=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(data){let c=~0;for(const b of data)c=table[(c^b)&255]^(c>>>8);return (~c)>>>0;}
function header(n){const b=new Uint8Array(n);return [b,new DataView(b.buffer)];}
export function zipMarkdown(files){
 const chunks=[],central=[];let offset=0,centralLength=0;
 for(const file of files){
   const name=bytes.encode(file.name),data=bytes.encode(file.text),crc=crc32(data);let [h,v]=header(30);
   v.setUint32(0,0x04034b50,true);v.setUint16(4,20,true);v.setUint16(6,0x800,true);v.setUint32(14,crc,true);v.setUint32(18,data.length,true);v.setUint32(22,data.length,true);v.setUint16(26,name.length,true);
   chunks.push(h,name,data);const localSize=h.length+name.length+data.length;
   [h,v]=header(46);v.setUint32(0,0x02014b50,true);v.setUint16(4,20,true);v.setUint16(6,20,true);v.setUint16(8,0x800,true);v.setUint32(16,crc,true);v.setUint32(20,data.length,true);v.setUint32(24,data.length,true);v.setUint16(28,name.length,true);v.setUint32(42,offset,true);
   central.push(h,name);centralLength+=h.length+name.length;offset+=localSize;
 }
 const [end,v]=header(22);v.setUint32(0,0x06054b50,true);v.setUint16(8,files.length,true);v.setUint16(10,files.length,true);v.setUint32(12,centralLength,true);v.setUint32(16,offset,true);
 return new Blob([...chunks,...central,end],{type:'application/zip'});
}
