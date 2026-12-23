export const eligible = (now:number,kick:number) => kick-now>15*60000 && kick-now<=7*86400000;
export type Mass = [number,number,number][];
export type PickScore = {home:number;away:number};

/** Minimum-relative-entropy tilt of mirrored historical finals. Fix win/loss/tie
 * mass separately. The Hessian is the weighted within-group covariance. */
export function distribution(pairs:number[][],total:number,margin:number,win:number,scale=16){
 const counts=new Map<number,number>();
 for(const [h,a] of pairs){
   if(!Number.isSafeInteger(h)||!Number.isSafeInteger(a)||Math.min(h!,a!)<0||Math.max(h!,a!)>=100) throw Error("Invalid score");
   for(const k of [100*h!+a!,100*a!+h!])counts.set(k,(counts.get(k)??0)+1);
 }
 const tie=pairs.filter(([h,a])=>h===a).length/pairs.length;
 const weights=[(1-tie)*win,(1-tie)*(1-win),tie];
 const cells=[...counts].map(([k,n])=>{
   const h=Math.floor(k/100),a=k%100;
   return {h,a,n,x:h+a,y:h-a,i:h>a?0:h<a?1:2,w:0};
 });
 let u=0,v=0;
 for(let step=0;step<25;step++){
   const z=[0,0,0],mx=[0,0,0],my=[0,0,0];
   for(const c of cells){
     c.w=c.n*Math.exp(u*c.x+v*c.y);
     z[c.i]!+=c.w;
   }
   let x=0,y=0,xx=0,xy=0,yy=0;
   for(const c of cells){
     const p=c.w/=z[c.i]!;
     mx[c.i]!+=p*c.x; my[c.i]!+=p*c.y;
     c.w*=weights[c.i]!;
     x+=c.w*c.x; y+=c.w*c.y;
   }
   const dx=total-x,dy=margin-y;
   if(Math.hypot(dx,dy)<1e-8){
     // Central representative final. Prefer nearby well-supported outcomes,
     // penalizing distortion of both margin and total.
     const loss=(c:typeof cells[number])=>((c.x-total)**2+(c.y-margin)**2)/scale-Math.log(c.w);
     const best=cells.filter(c=>c.i===(win>=.5?0:1)).sort((a,b)=>loss(a)-loss(b))[0]!;
     if(!best)break;
     return {home:best.h,away:best.a,tie,mass:cells.map(c=>[c.h,c.a,c.w]) as Mass};
   }
   for(const c of cells){
     const a=c.x-mx[c.i]!,b=c.y-my[c.i]!;
     xx+=c.w*a*a; xy+=c.w*a*b; yy+=c.w*b*b;
   }
   const det=xx*yy-xy*xy;
   if(!(det>1e-10))break;
   u+=(yy*dx-xy*dy)/det; v+=(xx*dy-xy*dx)/det;
 }
 throw Error("Score distribution did not reconcile");
}
export function grade(d:PickScore,p:number,h:number,a:number){
 const delta=d.home-h,other=d.away-a;
 return {winner:h===a?null:Number((p>=.5)===(h>a)),brier:h===a?null:(p-Number(h>a))**2,
 exact:Number(!delta&&!other),team:(Math.abs(delta)+Math.abs(other))/2,margin:Math.abs(delta-other),total:Math.abs(delta+other)};
}
