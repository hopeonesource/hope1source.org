let audio;
export async function playCue(){
  const C=window.AudioContext||window.webkitAudioContext;
  if(!C)return false;
  if(audio)return true;
  try{
    const ctx=audio=new C();await ctx.resume();const start=ctx.currentTime+.04;
    [261.626,329.628,392].forEach((f,i)=>{
      const t=start+i*.125,o=ctx.createOscillator(),g=ctx.createGain();
      o.type='sine';o.frequency.value=f;g.gain.setValueAtTime(.0001,t);
      g.gain.exponentialRampToValueAtTime(.072,t+.03);g.gain.exponentialRampToValueAtTime(.0001,t+.38);
      o.connect(g).connect(ctx.destination);o.start(t);o.stop(t+.4);
      if(i===2)o.onended=()=>{ctx.close().catch(()=>{});audio=undefined;};
    });return true;
  }catch{if(audio)audio.close().catch(()=>{});audio=undefined;return false;}
}
