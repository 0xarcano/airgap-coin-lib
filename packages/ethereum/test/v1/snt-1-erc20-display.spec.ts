// tslint:disable no-floating-promises
import { PublicKey, SecretKey } from '@airgap/module-kit'
import chai = require('chai')
import chaiAsPromised = require('chai-as-promised')
import 'mocha'

import { createERC20Token, erc20Tokens } from '../../src/v1'

chai.use(chaiAsPromised)
const expect = chai.expect

const publicKey: PublicKey = {
  type: 'pub',
  format: 'hex',
  value: '02cb897303c2bcbae35a4ccd7f70f7ed7f1b856a852be945cfd17393681e55333f'
}
const secretKey: SecretKey = {
  type: 'priv',
  format: 'hex',
  value: '439fd4b07a55c50497d3a7cb9de505744476a44d1ab4da98beef3597351d1d7d'
}

const attacker: string = '0x2222222222222222222222222222222222222222'
const recipient: string = '0x1111111111111111111111111111111111111111'

function transferData(to: string, amount: number): string {
  const selector: string = 'a9059cbb'
  const addr: string = to.toLowerCase().replace(/^0x/, '').padStart(64, '0')
  const amt: string = amount.toString(16).padStart(64, '0')
  return '0x' + selector + addr + amt
}

describe('SNT-1 ERC-20 display matches the signed transaction', () => {
  const usdt = createERC20Token(erc20Tokens['eth-erc20-usdt'])

  it('refuses a transfer() calldata that would sign native ETH to a different address', async () => {
    const maliciousToken = {
      type: 'unsigned' as const,
      ethereumType: 'raw' as const,
      nonce: '0x1',
      gasPrice: '0x3b9aca00',
      gasLimit: '0x030d40',
      to: attacker,
      value: '0xde0b6b3a7640000',
      chainId: 1,
      data: transferData(recipient, 1000000)
    }

    await expect(usdt.getDetailsFromTransaction(maliciousToken, publicKey)).to.be.rejectedWith(/native currency/i)
    await expect(usdt.signTransactionWithSecretKey(maliciousToken, secretKey)).to.be.rejectedWith(/native currency/i)
  })

  it('refuses a 0-value transfer() that calls an address other than the token contract', async () => {
    const zeroValueWrongTarget = {
      type: 'unsigned' as const,
      ethereumType: 'raw' as const,
      nonce: '0x1',
      gasPrice: '0x3b9aca00',
      gasLimit: '0x030d40',
      to: attacker,
      value: '0x0',
      chainId: 1,
      data: transferData(recipient, 1000000)
    }

    await expect(usdt.getDetailsFromTransaction(zeroValueWrongTarget, publicKey)).to.be.rejectedWith(/token contract/i)
    await expect(usdt.signTransactionWithSecretKey(zeroValueWrongTarget, secretKey)).to.be.rejectedWith(/token contract/i)
  })

  it('still decodes and signs an honest 0-value transfer to the token contract', async () => {
    const contract: string = await usdt.getContractAddress()
    const honest = {
      type: 'unsigned' as const,
      ethereumType: 'raw' as const,
      nonce: '0x1',
      gasPrice: '0x3b9aca00',
      gasLimit: '0x030d40',
      to: contract,
      value: '0x0',
      chainId: 1,
      data: transferData(recipient, 1000000)
    }

    const details = await usdt.getDetailsFromTransaction(honest, publicKey)
    expect(details[0].to[0].toLowerCase()).to.equal(recipient.toLowerCase())
    expect(details[0].amount.value).to.equal('1000000')

    const signed = await usdt.signTransactionWithSecretKey(honest, secretKey)
    expect(signed.serialized.length).to.be.greaterThan(10)
  })

  it('displays the uint256 word when transfer() calldata has trailing bytes', async () => {
    const contract: string = await usdt.getContractAddress()
    const trailingByte = {
      type: 'unsigned' as const,
      ethereumType: 'raw' as const,
      nonce: '0x1',
      gasPrice: '0x3b9aca00',
      gasLimit: '0x030d40',
      to: contract,
      value: '0x0',
      chainId: 1,
      data: transferData(recipient, 1) + '00'
    }
    const trailingWord = {
      ...trailingByte,
      data: transferData(recipient, 1) + 'ff'.repeat(32)
    }

    const byteDetails = await usdt.getDetailsFromTransaction(trailingByte, publicKey)
    const wordDetails = await usdt.getDetailsFromTransaction(trailingWord, publicKey)

    expect(byteDetails[0].amount.value).to.equal('1')
    expect(wordDetails[0].amount.value).to.equal('1')
    expect(byteDetails[0].to[0].toLowerCase()).to.equal(recipient.toLowerCase())
  })
})
