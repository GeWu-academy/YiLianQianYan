// Generated PCM fixtures. Never use a live microphone or a personal recording.
export function wave(name,silent=false){
  const rate=24000,frames=rate*15;
  const audio=Buffer.alloc(44+frames*2);
  audio.write("RIFF");audio.writeUInt32LE(audio.length-8,4);audio.write("WAVEfmt ",8);
  audio.writeUInt32LE(16,16);audio.writeUInt16LE(1,20);audio.writeUInt16LE(1,22);
  audio.writeUInt32LE(rate,24);audio.writeUInt32LE(rate*2,28);
  audio.writeUInt16LE(2,32);audio.writeUInt16LE(16,34);
  audio.write("data",36);audio.writeUInt32LE(frames*2,40);
  if(!silent)for(let i=0;i<frames;i++){
    const value=[86,172,440,787,1560,3120,4500].reduce((a,f)=>a+Math.sin(2*Math.PI*f*i/rate),0);
    audio.writeInt16LE(Math.round(value*2450*(.7+.3*Math.sin(i/rate*7))),44+i*2);
  }
  return {name,mimeType:"audio/wav",buffer:audio};
}
