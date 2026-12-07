/* Testimonial video slider: see css/tslider.css */
(function(){
  var mq=window.matchMedia('(max-width:940px)');
  var arrow=function(d){return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+(d<0?'M15 18l-6-6 6-6':'M9 18l6-6-6-6')+'"/></svg>'};
  [].slice.call(document.querySelectorAll('.tslider')).forEach(function(el){
    var track=el.querySelector('.ts-track');if(!track)return;
    var cards=[].slice.call(track.children),per=parseInt(getComputedStyle(el).getPropertyValue('--ts-per'),10)||3;
    var ctrl=document.createElement('div');ctrl.className='ts-ctrl';
    ctrl.innerHTML='<button class="ts-arrow ts-prev" type="button" aria-label="Previous testimonial">'+arrow(-1)+'</button><div class="ts-dots"></div><button class="ts-arrow ts-next" type="button" aria-label="Next testimonial">'+arrow(1)+'</button>';
    el.appendChild(ctrl);
    var prev=ctrl.querySelector('.ts-prev'),next=ctrl.querySelector('.ts-next'),dots=ctrl.querySelector('.ts-dots');
    cards.forEach(function(c,i){var b=document.createElement('button');b.type='button';b.setAttribute('aria-label','Show testimonial '+(i+1)+' of '+cards.length);b.addEventListener('click',function(){go(i)});dots.appendChild(b)});
    var dotEls=[].slice.call(dots.children);
    function step(){return cards.length>1?cards[1].offsetLeft-cards[0].offsetLeft:track.clientWidth}
    function go(i){cur=i;track.scrollTo({left:Math.max(0,cards[i].offsetLeft-cards[0].offsetLeft),behavior:'smooth'})}
    function update(){
      var over=track.scrollWidth>track.clientWidth+2;el.classList.toggle('ts-scroll',over);if(!over)return;
      var max=track.scrollWidth-track.clientWidth,x=track.scrollLeft,i=Math.round(x/step());
      if(x>=max-2)i=cards.length-1;
      if(!scrolling)cur=i;
      dotEls.forEach(function(d,k){d.setAttribute('aria-current',k===i?'true':'false')});
      prev.disabled=x<=2;next.disabled=x>=max-2;
    }
    function mode(){el.classList.toggle('ts-on',mq.matches||cards.length>per);requestAnimationFrame(update)}
    var cur=0;
    prev.addEventListener('click',function(){cur=Math.max(0,cur-1);go(cur)});
    next.addEventListener('click',function(){cur=Math.min(cards.length-1,cur+1);go(cur)});
    var t,st,scrolling=false;track.addEventListener('scroll',function(){scrolling=true;clearTimeout(st);st=setTimeout(function(){scrolling=false;update()},140);cancelAnimationFrame(t);t=requestAnimationFrame(update)},{passive:true});
    /* a playing video that is swiped out of view stops */
    if('IntersectionObserver' in window){var io=new IntersectionObserver(function(es){es.forEach(function(e){if(!e.isIntersecting){var v=e.target.querySelector('video');if(v&&!v.paused){v.pause();var f=v.closest('.tvid');if(f)f.classList.remove('playing')}}})},{root:track,threshold:0.4});cards.forEach(function(c){io.observe(c)})}
    if(mq.addEventListener)mq.addEventListener('change',mode);else mq.addListener(mode);
    window.addEventListener('resize',function(){requestAnimationFrame(update)});
    mode();
  });
})();
