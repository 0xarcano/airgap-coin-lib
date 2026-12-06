// tslint:disable no-floating-promises
import { PublicKey, SecretKey } from '@airgap/module-kit'
import Common from '@ethereumjs/common'
import { FeeMarketEIP1559Transaction } from '@ethereumjs/tx'
import chai = require('chai')
import chaiAsPromised = require('chai-as-promised')
import 'mocha'

import { createEthereumProtocol, EthereumTypedUnsignedTransaction, EthereumUnsignedTransaction } from '../../src/v1'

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

function rawTransfer(chainId: number): EthereumUnsignedTransaction {
  return {
    type: 'unsigned',
    ethereumType: 'raw',
    nonce: '0x1',
    gasPrice: '0x3b9aca00',
    gasLimit: '0x5208',
    to: attacker,
    value: '0xde0b6b3a7640000',
    chainId,
    data: '0x'
  }
}

function typedTransfer(chainId: number): EthereumTypedUnsignedTransaction {
  const common: Common = Common.custom({ chainId }, { hardfork: 'london' })
  const transaction: FeeMarketEIP1559Transaction = FeeMarketEIP1559Transaction.fromTxData(
    {
      nonce: '0x1',
      maxFeePerGas: '0x3b9aca00',
      maxPriorityFeePerGas: '0x3b9aca00',
      gasLimit: '0x5208',
      to: attacker,
      value: '0xde0b6b3a7640000',
      chainId,
      data: '0x'
    },
    { common }
  )

  return {
    type: 'unsigned',
    ethereumType: 'typed',
    serialized: transaction.serialize().toString('hex'),
    derivationPath: "m/44'/60'/0'/0/0",
    masterFingerprint: '00000000'
  }
}

describe('SNT-2 raw Ethereum requests must match the protocol chain', () => {
  const ethereum = createEthereumProtocol()

  it('refuses a raw chainId 10 request on an Ethereum account', async () => {
    const wrongChain: EthereumUnsignedTransaction = rawTransfer(10)

    await expect(ethereum.getDetailsFromTransaction(wrongChain, publicKey)).to.be.rejectedWith(
      'Refusing chainId 10; this account signs for chainId 1'
    )
    await expect(ethereum.signTransactionWithSecretKey(wrongChain, secretKey)).to.be.rejectedWith(
      'Refusing chainId 10; this account signs for chainId 1'
    )
  })

  it('still signs a raw chainId 1 transfer and records the chain on the details', async () => {
    const honest = rawTransfer(1)
    const details = await ethereum.getDetailsFromTransaction(honest, publicKey)

    expect(details[0].amount.value).to.equal('1000000000000000000')
    expect(details[0].extra.chainId).to.equal(1)

    const signed = await ethereum.signTransactionWithSecretKey(honest, secretKey)
    expect(signed.serialized.length).to.be.greaterThan(10)
  })

  it('still signs a raw request whose chainId matches a non-mainnet protocol', async () => {
    const optimism = createEthereumProtocol({ network: { chainId: 10 } })
    const details = await optimism.getDetailsFromTransaction(rawTransfer(10), publicKey)

    expect(details[0].extra.chainId).to.equal(10)
    const signed = await optimism.signTransactionWithSecretKey(rawTransfer(10), secretKey)
    expect(signed.serialized.length).to.be.greaterThan(10)
  })

  it('still warns and signs a typed EIP-1559 request for another chain', async () => {
    const typed = typedTransfer(10)
    const details = await ethereum.getDetailsFromTransaction(typed, publicKey)
    const alertText: string = JSON.stringify(details[0].uiAlerts)

    expect(alertText).to.match(/Optimism/)
    const signed = await ethereum.signTransactionWithSecretKey(typed, secretKey)
    expect(signed.serialized.length).to.be.greaterThan(10)
  })
})
