const size=33,dataCodewords=80,eccCodewords=20
const exp=new Uint8Array(512),log=new Uint8Array(256)
let value=1
for(let i=0;i<255;i++){exp[i]=value;log[value]=i;value<<=1;if(value&0x100)value^=0x11d}
for(let i=255;i<512;i++)exp[i]=exp[i-255]!

function multiply(a:number,b:number){return a===0||b===0?0:exp[log[a]!+log[b]!]!}
function divisor(degree:number){const result=new Uint8Array(degree);result[degree-1]=1;let root=1
  for(let i=0;i<degree;i++){for(let j=0;j<degree;j++){result[j]=multiply(result[j]!,root);if(j+1<degree)result[j]^=result[j+1]!}root=multiply(root,2)}return result}
function remainder(bytes:Uint8Array){const generator=divisor(eccCodewords),result=new Uint8Array(eccCodewords)
  for(const byte of bytes){const factor=byte^result[0]!;result.copyWithin(0,1);result[eccCodewords-1]=0
    for(let i=0;i<eccCodewords;i++)result[i]^=multiply(generator[i]!,factor)}return result}
function append(bits:number[],value:number,count:number){for(let i=count-1;i>=0;i--)bits.push((value>>>i)&1)}
function codewords(text:string){const bytes=new TextEncoder().encode(text)
  if(bytes.length>78)throw new Error('QR destination is too long (78 UTF-8 bytes maximum).')
  const bits:number[]=[];append(bits,0b0100,4);append(bits,bytes.length,8);for(const byte of bytes)append(bits,byte,8)
  for(let i=0;i<Math.min(4,640-bits.length);i++)bits.push(0)
  while(bits.length%8)bits.push(0)
  const words:number[]=[];for(let i=0;i<bits.length;i+=8)words.push(bits.slice(i,i+8).reduce((n,b)=>n*2+b,0))
  for(let pad=0;words.length<dataCodewords;pad++)words.push(pad%2===0?0xec:0x11)
  const data=new Uint8Array(words),ecc=remainder(data);return Uint8Array.from([...data,...ecc])
}
function formatBits(mask:number){let bits=((1<<3)|mask)<<10;const divisorValue=0x537
  while(Math.floor(Math.log2(bits))-Math.floor(Math.log2(divisorValue))>=0)bits^=divisorValue<<(
    Math.floor(Math.log2(bits))-Math.floor(Math.log2(divisorValue)))
  return ((((1<<3)|mask)<<10)|bits)^0x5412
}
function maskAt(mask:number,x:number,y:number){switch(mask){case 0:return (x+y)%2===0;case 1:return y%2===0;case 2:return x%3===0;case 3:return (x+y)%3===0;
  case 4:return (Math.floor(y/2)+Math.floor(x/3))%2===0;case 5:return x*y%2+x*y%3===0;case 6:return (x*y%2+x*y%3)%2===0;default:return ((x+y)%2+x*y%3)%2===0}}
function build(mask:number,words:Uint8Array){const matrix:(boolean|null)[][]=Array.from({length:size},()=>Array<boolean|null>(size).fill(null))
  const finder=(left:number,top:number)=>{for(let dy=-1;dy<=7;dy++)for(let dx=-1;dx<=7;dx++){const x=left+dx,y=top+dy
    if(x>=0&&x<size&&y>=0&&y<size){const dist=Math.max(Math.abs(dx-3),Math.abs(dy-3));matrix[y]![x]=dist!==2&&dist!==4}}}
  finder(0,0);finder(size-7,0);finder(0,size-7)
  for(let i=8;i<size-8;i++){matrix[6]![i]=i%2===0;matrix[i]![6]=i%2===0}
  for(let dy=-2;dy<=2;dy++)for(let dx=-2;dx<=2;dx++)matrix[26+dy]![26+dx]=Math.max(Math.abs(dx),Math.abs(dy))!==1
  const format=formatBits(mask)
  for(let i=0;i<=5;i++)matrix[i]![8]=((format>>>i)&1)!==0
  matrix[7]![8]=((format>>>6)&1)!==0;matrix[8]![8]=((format>>>7)&1)!==0;matrix[8]![7]=((format>>>8)&1)!==0
  for(let i=9;i<15;i++)matrix[8]![14-i]=((format>>>i)&1)!==0
  for(let i=0;i<8;i++)matrix[8]![size-1-i]=((format>>>i)&1)!==0
  for(let i=8;i<15;i++)matrix[size-15+i]![8]=((format>>>i)&1)!==0
  matrix[size-8]![8]=true
  let bit=0,up=true
  for(let right=size-1;right>=1;right-=2){if(right===6)right=5
    for(let vert=0;vert<size;vert++){const y=up?size-1-vert:vert
      for(let offset=0;offset<2;offset++){const x=right-offset;if(matrix[y]![x]!==null)continue
        const dark=bit<words.length*8&&((words[bit>>>3]!>>>(7-(bit&7)))&1)===1
        matrix[y]![x]=dark!==maskAt(mask,x,y);bit++}}
    up=!up}
  return matrix as boolean[][]
}
function penalty(matrix:boolean[][]){let total=0
  for(let y=0;y<size;y++){for(let x=0;x<size;x++){const color=matrix[y]![x]!
      if(x+1<size&&y+1<size&&color===matrix[y]![x+1]&&color===matrix[y+1]![x]&&color===matrix[y+1]![x+1])total+=3}
    let runColor=matrix[y]![0]!,run=1
    for(let x=1;x<size;x++){if(matrix[y]![x]===runColor)run++;else{if(run>=5)total+=run-2;runColor=matrix[y]![x]!;run=1}}
    if(run>=5)total+=run-2
    const line=matrix[y]!.map(bit=>bit?'1':'0').join('')
    for(let i=0;i<=size-11;i++)if(line.slice(i,i+11)==='10111010000'||line.slice(i,i+11)==='00001011101')total+=40}
  for(let x=0;x<size;x++){let color=matrix[0]![x]!,run=1
    for(let y=1;y<size;y++){if(matrix[y]![x]===color)run++;else{if(run>=5)total+=run-2;color=matrix[y]![x]!;run=1}}
    if(run>=5)total+=run-2}
  const dark=matrix.flat().filter(Boolean).length;total+=Math.floor(Math.abs(dark*100/(size*size)-50)/5)*10
  return total
}
export function qrMatrix(text:string){const words=codewords(text);let best:boolean[][]|undefined,score=Number.POSITIVE_INFINITY
  for(let mask=0;mask<8;mask++){const matrix=build(mask,words),current=penalty(matrix);if(current<score){score=current;best=matrix}}
  return best!
}
export function qrSvg(text:string,extent=264){const matrix=qrMatrix(text),quiet=4,full=size+quiet*2
  const path=matrix.flatMap((row,y)=>row.flatMap((dark,x)=>dark?[`M${x+quiet} ${y+quiet}h1v1h-1z`]:[])).join('')
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${full} ${full}" width="${extent}" height="${extent}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="#fff"/><path d="${path}" fill="#000"/></svg>`
}
