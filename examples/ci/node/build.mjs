import {mkdirSync,writeFileSync} from 'node:fs'
import {render} from './page.mjs'

mkdirSync('dist',{recursive:true})
writeFileSync('dist/index.html',render())
