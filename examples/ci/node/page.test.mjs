import assert from 'node:assert/strict'
import test from 'node:test'
import {render} from './page.mjs'

test('renders the project heading',()=>assert.equal(render(),'<h1>FlowKernel Node</h1>'))
