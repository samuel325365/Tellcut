import {libraryRoot} from '@tellcut/media-node';
import {PROJECTS_DIR} from '../project-arg.ts';
import {catalog,installBlocks} from './blocks.ts';

const pool=installBlocks(libraryRoot(PROJECTS_DIR));
console.log('Tellcut 2.0 可用積木 '+pool.length+' / '+catalog.length);
for(const b of catalog){
  if(!pool.includes(b))console.warn('保留個人版本，略過 '+b.slug);
}
