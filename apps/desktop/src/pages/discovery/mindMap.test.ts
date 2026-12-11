import { expect, it } from 'vitest';
import { MapController } from '../../../../../shared/mind-map/controller';
import { cleanTree, type MapReply, type MapUpdate, type MapAssets } from '../../../../../shared/mind-map/model';
import { digest, receiveMapFile } from '../../../../../shared/mind-map/transfer';
import type { LoungeAttachmentManager } from '../../../../../shared/lounge/attachmentManager';
import type { AttachmentSink } from '../../../../../shared/lounge/attachments';

function fixture(exchange?: (request: MapUpdate) => Promise<MapReply>) {
  let text: string | null = null;
  const files = new Map<string,Uint8Array>();
  const assets: MapAssets = { has: async key => files.has(key), read: async key => files.get(key),
    write: async (key,bytes) => { files.set(key,bytes); } };
  const options = { assets, scope:'test', device:'Device-A', root:'root', exchange,
    peers: {} as LoungeAttachmentManager, read: () => text, write: (_: string,value: string) => { text = value; } };
  return { assets, controller:new MapController(options), restore: () => new MapController(options) };
}
const reply = (topic:string, revision:number):MapReply => ({
  document: { id:'root',topic }, revision, conflict:false, replicas:{},
});
it('keeps an edit made while the first cloud read is in flight', async () => {
  let finish!: (value:MapReply)=>void;
  const { controller,restore } = fixture(() => new Promise(resolve => { finish=resolve; }));
  const reading = controller.sync();
  controller.edit({id:'root',topic:'offline draft'});
  finish(reply('other device',2)); await reading;
  expect(controller.state.conflict).toBe(true);
  expect(restore().tree.topic).toBe('offline draft');
});
it('publishes only attachment metadata and restores source devices offline',async () => {
  const requests:MapUpdate[]=[];
  const bytes=new Uint8Array([1,2,3]), hash=digest(bytes);
  const { controller,restore }=fixture(async request => {
    requests.push(request);
    return { ...reply('root',1),document:request.document ?? controller.tree,replicas:{[hash]:['Device-A']} };
  });
  await controller.attach('root',{name:'notes.txt',size:3,mime:'text/plain'},bytes);
  await controller.sync();
  expect(requests.some(request=>request.document?.files?.[0].hash===hash)).toBe(true);
  expect(requests.every(request=>!JSON.stringify(request).includes('AQID'))).toBe(true);
  expect(restore().state.replicas[hash]).toEqual(['Device-A']);
});
it('discards interrupted or corrupt transfers before publishing a replica',async () => {
  const { assets }=fixture();
  const hash=digest(new Uint8Array([1,2,3])), file={hash,name:'file',size:3,mime:''};
  for (const data of ['AQI=', 'AQIE']) {
    const peers={ download: async (_:unknown,sink:AttachmentSink)=>{ await sink.write(data); return sink.finish(); } };
    await expect(receiveMapFile(file,assets,peers as unknown as LoungeAttachmentManager,
      new AbortController().signal)).rejects.toThrow();
    expect(await assets.has(hash)).toBe(false);
  }
});
it('only passes plain text and local attachment references into the renderer',()=>{
  const unsafe={id:'root',topic:'<test>',dangerouslySetInnerHTML:'<test>',image:{url:'https://invalid.example'}};
  expect(cleanTree(unsafe)).toEqual({id:'root',topic:'<test>'});
});
