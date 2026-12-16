import numpy as np
from scipy.io import wavfile
from scipy import signal
from pathlib import Path
r,fx=wavfile.read('Effects.wav')
assert r==48000
fx=fx.astype(float)/32768
src=signal.resample_poly(np.fromfile('Song.f32','<f4').reshape(-1,2),160,147,axis=0)
bed=np.zeros_like(fx)
t=np.arange(len(fx))/r
def db(d):return 10**(d/20)
def ramp(a,b):
 u=np.clip((t-a)/(b-a),0,1)
 return u*u*(3-2*u)
def window(a,b,att=.2,rel=.3):return ramp(a-att,a)*(1-ramp(b,b+rel))
def export(name,x):wavfile.write(name+'.wav',r,np.rint(x*32767).clip(-32767,32767).astype('<i2'))
def energy(x):
 f=signal.sosfilt(np.array([[1.53512486,-2.69169619,1.19839281,1,-1.69065929,.73248077],[1,-2,1,1,-1.99004745,.99007225]]),x,axis=0)
 block=np.sum(f**2,axis=1).reshape(-1,4800).mean(axis=1)
 e=np.convolve(block,np.ones(4)/4,mode='valid')
 e=e[e>1e-7];e=e[e>np.mean(e)*.1]
 return -.691+10*np.log10(e.mean())
q=60/164
def play(dst,source,stop,lead,attack,release,trim=0):
 i=round((dst-lead)*r);j=round(stop*r)
 offset=round((source-dst)*r)
 z=src[i+offset:j+offset].astype(float)
 assert len(z)==j-i
 n=round(attack*r);m=round(release*r)
 z[:n]*=np.sin(np.linspace(0,np.pi*.5,n))[:,None]
 z[-m:]*=np.cos(np.linspace(0,np.pi*.5,m))[:,None]
 bed[i:j]+=z*db(trim)
# Short kick/snare phrases in the source where the bass has dropped out.
# Trim the preceding bass note before each kick and retain the snare decay.
intro=[
 (7.427,0),(4.867,-.3),(3.767,.4),(7.792,0),
 (4.502,.2),(4.867,0),(9.612,0),(9.972,.3),
 (7.427,.2),(7.792,-.1),(6.697,-.3),(4.867,.1),
 (3.767,.4),(9.972,.2),(9.612,.2),(7.792,.5)]
for j,(cue,trim) in enumerate(intro):
 dst=5.40+j*q
 play(dst,cue,dst+q-.004,-.002,.005,.016,trim)
# Four bars of kit. Play the opening E figure from the start of the full riff.
# Join the next A phrase just before the attack. The final twenty bars stay in sync.
entry=5.40+16*q
change=entry+16*q
first=87.927-16*q
resume=87.927+16*q
play(entry,first,change-.007,.009,.008,.027)
play(change,resume,49.50,.034,.027,.16)
# Keep keyboard attacks and the flag fabric audible without pumping on each key.
typing=window(12.16,15.90,.36,.34)+window(23.44,26.75,.34,.31)+window(33.79,36.24,.32,.28)
level=1.15*(1-ramp(10.85,11.25))-2.7*typing-1.45*window(5.34,6.03)-1.8*window(41.10,42.05)-1.05*window(16.99,17.26,.12,.26)
level-=1.1*window(38.9,40.32,.36,.33)
bed*=db(level)[:,None]
bed*=db(-19.15-energy(bed))
fx*=db(1.15*ramp(7.25,9.5)+2.2*window(17.02,17.39))[:,None]
out=fx+bed
peak=abs(signal.resample_poly(out,4,1,axis=0)).max()
mult=min(1,.865/peak)
for name,data in [('Mix-Backbeat',out),('Music-Backbeat',bed),('Effects-Backbeat',fx)]:
 export(name,data*mult)
 print(name,energy(data*mult),'peak',abs(data*mult).max())
print('entry, A phrase, final hit, peak',entry,change,change+123.052-resume,peak*mult)
